# Export OPC UA variable NodeIDs through an existing collector container.
param(
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$Fingerprint,
    [Parameter(Mandatory=$true)][string]$Endpoint,
    [string]$Container = 'digitaltwin-offline-collector-server-1',
    [string]$OutputPath = (Join-Path (Get-Location) 'opcua-nodes.csv'),
    [string]$StartNodeId = 'i=85',
    [ValidateRange(1,10000000)][int]$MaxNodes = 200000,
    [ValidateRange(1,1440)][int]$TimeoutMinutes = 30,
    [ValidateRange(0,1000)][int]$MaxDepth = 0,
    [switch]$IncludeStandardNodes,
    [switch]$IncludeProperties,
    [switch]$IncludeFolders
)
$ErrorActionPreference = 'Stop'
$output = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputPath)
if (Test-Path -LiteralPath $output) { throw "Output already exists: $output" }
if (!(Test-Path -LiteralPath (Split-Path -Parent $output) -PathType Container)) {
    throw 'The output directory must exist.'
}
$remote = '/tmp/dt-nodes-' + [guid]::NewGuid().ToString('N') + '.csv'
$partial = $output + '.' + [guid]::NewGuid().ToString('N') + '.partial'
$incomplete = Join-Path (Split-Path -Parent $output) (
    [IO.Path]::GetFileNameWithoutExtension($output) + '.incomplete-' +
    [guid]::NewGuid().ToString('N').Substring(0, 8) + '.csv'
)
$program = @'
import asyncio
import contextlib
import csv
import os
import sys
from collections import deque
from pathlib import Path
from time import monotonic

from asyncua import Client, ua
from collectwire.opcua import CertificateDiscoveryIn
from collector_server.apps.collect.drivers.opcua.discovery import discover_certificate
from collector_server.apps.collect.drivers.opcua.security import configure_security


async def references(client, node_id):
    query = ua.BrowseDescription()
    query.NodeId = node_id
    query.BrowseDirection = ua.BrowseDirection.Forward
    query.ReferenceTypeId = ua.NodeId(ua.ObjectIds.HierarchicalReferences)
    query.IncludeSubtypes = True
    query.NodeClassMask = int(ua.NodeClass.Object | ua.NodeClass.Variable)
    query.ResultMask = int(ua.BrowseResultMask.All)
    params = ua.BrowseParameters()
    params.NodesToBrowse = [query]
    params.RequestedMaxReferencesPerNode = 250
    results = await client.uaclient.browse(params)
    continuation = None
    try:
        while True:
            if len(results) != 1:
                raise RuntimeError(f"Unexpected browse result count for {node_id.to_string()}")
            result = results[0]
            continuation = result.ContinuationPoint
            result.StatusCode.check()
            for reference in result.References or []:
                yield reference
            if not continuation:
                return
            following = ua.BrowseNextParameters()
            following.ContinuationPoints = [continuation]
            following.ReleaseContinuationPoints = False
            results = await client.uaclient.browse_next(following)
    finally:
        if continuation:
            release = ua.BrowseNextParameters()
            release.ContinuationPoints = [continuation]
            release.ReleaseContinuationPoints = True
            with contextlib.suppress(Exception):
                await asyncio.wait_for(client.uaclient.browse_next(release), 3)


def cell(value):
    text = str(value or "")
    return "'" + text if text.lstrip().startswith(("=", "+", "-", "@")) else text


async def export(client, start, target, limit, include_standard, include_properties, max_depth, include_folders):
    ns_uris = await client.get_namespace_array()
    root = client.get_node(start)
    root_name = (await root.read_browse_name()).Name or start
    queue = deque([(root.nodeid, "/" + root_name, 0)])
    visited = {root.nodeid}
    remote_refs = 0
    properties_skipped = 0
    objects_found = 0
    property_reference = ua.NodeId(ua.ObjectIds.HasProperty)
    property_type = ua.NodeId(ua.ObjectIds.PropertyType)
    rows = 0
    browsed = 0
    started = monotonic()
    next_progress = started + 5
    with open(target, "x", encoding="utf-8-sig", newline="") as stream:
        sheet = csv.writer(stream)
        sheet.writerow(("NodeID", "BrowseName", "DisplayName", "BrowsePath", "NamespaceIndex", "NamespaceURI", "Depth", "NodeClass"))
        root_class = await root.read_node_class()
        root_is_property = root_class == ua.NodeClass.Variable and await root.read_type_definition() == property_type
        if root_is_property and not include_properties:
            properties_skipped += 1
            queue.clear()
        elif root_class == ua.NodeClass.Variable and (include_standard or root.nodeid.NamespaceIndex != 0):
            index = root.nodeid.NamespaceIndex
            label = (await root.read_display_name()).Text
            sheet.writerow((root.nodeid.to_string(), cell(root_name), cell(label),
                            cell("/" + root_name), index, cell(ns_uris[index]), 0, "Variable"))
            rows += 1
        while queue:
            parent, parent_path, parent_depth = queue.popleft()
            depth = parent_depth + 1
            async with contextlib.aclosing(references(client, parent)) as children:
                async for ref in children:
                    expanded = ref.NodeId
                    if getattr(expanded, "ServerIndex", 0):
                        remote_refs += 1
                        continue
                    if not include_properties and (
                        ref.ReferenceTypeId == property_reference or ref.TypeDefinition == property_type
                    ):
                        properties_skipped += 1
                        continue
                    index = expanded.NamespaceIndex
                    namespace_uri = getattr(expanded, "NamespaceUri", None)
                    if namespace_uri:
                        index = ns_uris.index(namespace_uri)
                    node = ua.NodeId(expanded.Identifier, index, expanded.NodeIdType)
                    if node in visited:
                        continue
                    if len(visited) >= limit:
                        raise RuntimeError(f"Browse limit reached ({limit}); increase MaxNodes or select a smaller StartNodeId.")
                    visited.add(node)
                    name = ref.BrowseName.Name or node.to_string()
                    path = parent_path + "/" + name
                    if max_depth == 0 or depth < max_depth:
                        queue.append((node, path, depth))
                    if ref.NodeClass == ua.NodeClass.Object:
                        objects_found += 1
                        if include_folders:
                            sheet.writerow((node.to_string(), cell(name), cell(ref.DisplayName.Text),
                                            cell(path), index, cell(ns_uris[index]), depth, "Object"))
                    if ref.NodeClass == ua.NodeClass.Variable and (include_standard or index != 0):
                        sheet.writerow((node.to_string(), cell(name), cell(ref.DisplayName.Text),
                                        cell(path), index, cell(ns_uris[index]), depth, "Variable"))
                        rows += 1
            browsed += 1
            now = monotonic()
            if now >= next_progress:
                print(f"Browse progress: {browsed} browsed, {len(queue)} queued, "
                      f"{rows} variables, {properties_skipped} property references skipped, "
                      f"{now - started:.0f}s elapsed.", flush=True)
                next_progress = now + 5
    print(f"Exported {rows} variables; found {objects_found} objects; visited {len(visited)} nodes; "
          f"skipped {properties_skipped} property references and {remote_refs} cross-server references.")


async def main():
    endpoint, expected, start, target, limit, minutes, standard, properties, depth, folders = sys.argv[1:]
    request = CertificateDiscoveryIn(endpoint=endpoint)
    pki = Path(os.environ["COLLECT_OPCUA_PKI_DIR"])
    found = await discover_certificate(request)
    if found.sha256 != expected.lower():
        raise SystemExit(f"Server fingerprint mismatch: {found.sha256}")
    client = Client(request.endpoint, timeout=8)
    await configure_security(client, pki, expected.lower(), found.certificate_der)
    try:
        await asyncio.wait_for(client.connect(), timeout=25)
        print(f"Session connected. Browsing from {start}, up to {minutes} minutes. "
              f"Maximum depth: {depth if int(depth) else 'unlimited'}.", flush=True)
        async with asyncio.timeout(int(minutes) * 60):
            await export(client, start, target, int(limit), standard == "1", properties == "1", int(depth), folders == "1")
    finally:
        with contextlib.suppress(Exception):
            await asyncio.wait_for(client.disconnect(), timeout=4)


asyncio.run(main())
'@
try {
    $standard = if ($IncludeStandardNodes) { '1' } else { '0' }
    $properties = if ($IncludeProperties) { '1' } else { '0' }
    $folders = if ($IncludeFolders) { '1' } else { '0' }
    $program | & docker exec -i $Container python - $Endpoint $Fingerprint $StartNodeId $remote $MaxNodes $TimeoutMinutes $standard $properties $MaxDepth $folders
    if ($LASTEXITCODE -ne 0) {
        & docker exec $Container test -s $remote
        if ($LASTEXITCODE -eq 0) {
            & docker cp "${Container}:$remote" $partial
            if ($LASTEXITCODE -eq 0) {
                Move-Item -LiteralPath $partial -Destination $incomplete -ErrorAction Stop
                throw "OPC UA export did not complete. Incomplete CSV saved: $incomplete"
            }
            throw 'OPC UA export did not complete and copying the incomplete CSV failed.'
        }
        throw 'OPC UA export did not complete.'
    }
    & docker cp "${Container}:$remote" $partial
    if ($LASTEXITCODE -ne 0) { throw 'Copying the exported CSV failed.' }
    Move-Item -LiteralPath $partial -Destination $output -ErrorAction Stop
    Write-Host "CSV saved: $output"
} finally {
    & docker exec $Container rm -f $remote 2>$null | Out-Null
    if (Test-Path -LiteralPath $partial) { Remove-Item -LiteralPath $partial }
}
