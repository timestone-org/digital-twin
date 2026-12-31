"""空调数据集与指标目录。"""

from dataclasses import dataclass

DATASET_RAW_MINUTE = "raw_minute"  # 原始分钟级数据集键
SOURCE_TIME_COLUMN = "CT"  # 外部视图时间列名

UNIT_CELSIUS = "℃"  # 摄氏度单位
UNIT_PERCENT = "%"  # 百分比单位
UNIT_KILOPASCAL = "kPa"  # 千帕单位
UNIT_HERTZ = "Hz"  # 赫兹单位

# 温度指标分组
GROUP_TEMPERATURE = "temperature"
# 湿度指标分组
GROUP_HUMIDITY = "humidity"
# 压力指标分组
GROUP_PRESSURE = "pressure"
# 频率指标分组
GROUP_FREQUENCY = "frequency"


@dataclass(frozen=True)
class MetricSpec:
    """数据集中的单个可读指标定义。"""

    key: str
    name: str
    unit: str
    group: str
    is_limitable: bool = False
    is_charted_by_default: bool = False


@dataclass(frozen=True)
class DatasetSpec:
    """空调数据集定义。"""

    key: str
    name: str
    description: str
    metrics: tuple[MetricSpec, ...]


RAW_MINUTE_METRICS: tuple[MetricSpec, ...] = (  # 原始分钟级指标目录
    MetricSpec(
        key="workshop_temp_avg",
        name="车间温度平均值",
        unit=UNIT_CELSIUS,
        group=GROUP_TEMPERATURE,
        is_limitable=True,
        is_charted_by_default=True,
    ),
    MetricSpec(
        key="workshop_humidity_avg",
        name="车间湿度平均值",
        unit=UNIT_PERCENT,
        group=GROUP_HUMIDITY,
        is_limitable=True,
        is_charted_by_default=True,
    ),
    MetricSpec(
        key="ac_temp_setpoint",
        name="温度设定值",
        unit=UNIT_CELSIUS,
        group=GROUP_TEMPERATURE,
        is_charted_by_default=True,
    ),
    MetricSpec(
        key="ac_humidity_setpoint",
        name="湿度设定值",
        unit=UNIT_PERCENT,
        group=GROUP_HUMIDITY,
        is_charted_by_default=True,
    ),
    MetricSpec(
        key="fresh_air_temp",
        name="新风温度",
        unit=UNIT_CELSIUS,
        group=GROUP_TEMPERATURE,
    ),
    MetricSpec(
        key="fresh_air_humidity",
        name="新风湿度",
        unit=UNIT_PERCENT,
        group=GROUP_HUMIDITY,
    ),
    MetricSpec(
        key="supply_air_temp",
        name="送风温度",
        unit=UNIT_CELSIUS,
        group=GROUP_TEMPERATURE,
    ),
    MetricSpec(
        key="supply_air_humidity",
        name="送风湿度",
        unit=UNIT_PERCENT,
        group=GROUP_HUMIDITY,
    ),
    MetricSpec(
        key="return_air_temp",
        name="回风温度",
        unit=UNIT_CELSIUS,
        group=GROUP_TEMPERATURE,
    ),
    MetricSpec(
        key="return_air_humidity",
        name="回风湿度",
        unit=UNIT_PERCENT,
        group=GROUP_HUMIDITY,
    ),
    MetricSpec(
        key="mixed_air_temp",
        name="混风温度",
        unit=UNIT_CELSIUS,
        group=GROUP_TEMPERATURE,
    ),
    MetricSpec(
        key="mixed_air_humidity",
        name="混风湿度",
        unit=UNIT_PERCENT,
        group=GROUP_HUMIDITY,
    ),
    MetricSpec(
        key="chilled_water_supply_temp",
        name="冷冻水供水温度",
        unit=UNIT_CELSIUS,
        group=GROUP_TEMPERATURE,
    ),
    MetricSpec(
        key="chilled_water_supply_pressure",
        name="冷冻水供水压力",
        unit=UNIT_KILOPASCAL,
        group=GROUP_PRESSURE,
    ),
    MetricSpec(
        key="heat_steam_temp",
        name="加热蒸汽温度",
        unit=UNIT_CELSIUS,
        group=GROUP_TEMPERATURE,
    ),
    MetricSpec(
        key="heat_steam_pressure",
        name="加热蒸汽压力",
        unit=UNIT_KILOPASCAL,
        group=GROUP_PRESSURE,
    ),
    MetricSpec(
        key="humidify_steam_temp",
        name="加湿蒸汽温度",
        unit=UNIT_CELSIUS,
        group=GROUP_TEMPERATURE,
    ),
    MetricSpec(
        key="humidify_steam_pressure",
        name="加湿蒸汽压力",
        unit=UNIT_KILOPASCAL,
        group=GROUP_PRESSURE,
    ),
    MetricSpec(
        key="fan_frequency",
        name="送风机频率",
        unit=UNIT_HERTZ,
        group=GROUP_FREQUENCY,
    ),
)

RAW_MINUTE_METRIC_KEYS: tuple[str, ...] = tuple(  # 原始分钟级指标键有序元组
    metric.key for metric in RAW_MINUTE_METRICS
)
RAW_MINUTE_METRIC_KEY_SET: frozenset[str] = frozenset(  # 原始分钟级指标键集合
    RAW_MINUTE_METRIC_KEYS
)

OUTDOOR_METRICS = (  # 可选的共享气象站指标
    MetricSpec("outdoor_temp", "室外温度", UNIT_CELSIUS, GROUP_TEMPERATURE),
    MetricSpec(
        "outdoor_humidity", "室外相对湿度", UNIT_PERCENT, GROUP_HUMIDITY
    ),
)

DATASETS: tuple[DatasetSpec, ...] = (  # 数据集目录
    DatasetSpec(
        key=DATASET_RAW_MINUTE,
        name="原始数据",
        description="逐分钟记录的 19 个测点原值，来自现场能源管理系统",
        metrics=RAW_MINUTE_METRICS,
    ),
)

_BY_KEY = {dataset.key: dataset for dataset in DATASETS}  # 数据集键索引


def find_dataset(key: str) -> DatasetSpec | None:
    """按键查找数据集，不存在时返回 None。

    Args: key。
    """
    return _BY_KEY.get(key)


def dataset_keys() -> frozenset[str]:
    """返回全部数据集键。"""
    return frozenset(_BY_KEY)


def metric_keys(dataset: DatasetSpec) -> tuple[str, ...]:
    """返回指定数据集按展示顺序排列的指标键。

    Args: dataset。
    """
    return tuple(metric.key for metric in dataset.metrics)


def limitable_metric_keys() -> frozenset[str]:
    """返回全部支持配置达标范围的指标键。"""
    return frozenset(
        metric.key
        for dataset in DATASETS
        for metric in dataset.metrics
        if metric.is_limitable
    )
