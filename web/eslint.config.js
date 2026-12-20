/** @fileoverview 前端工作区 ESLint 平面规则配置。 */
import js from '@eslint/js'
import vue from 'eslint-plugin-vue'
import tseslint from 'typescript-eslint'
import vueParser from 'vue-eslint-parser'

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      '**/storybook-static/**',
      // 第三方静态产物目录
      'app/public/draco/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  ...vue.configs['flat/recommended'],
  {
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        parser: tseslint.parser,
        project: ['./app/tsconfig.json', './packages/*/tsconfig.json'],
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: ['.vue'],
      },
    },
    rules: {
      // 类型安全规则
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-non-null-assertion': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-floating-promises': 'error',
      '@typescript-eslint/no-misused-promises': 'error',
      'vue/no-mutating-props': 'error',
      'vue/require-explicit-emits': 'error',
      'vue/require-v-for-key': 'error',
      // 禁用直接渲染 HTML 以防止 XSS
      'vue/no-v-html': 'error',
      // 禁止计算属性产生副作用
      'vue/no-side-effects-in-computed-properties': 'error',
      // 禁止解构 props 破坏响应性
      'vue/no-setup-props-reactivity-loss': 'error',
      'vue/no-ref-as-operand': 'error',
      'vue/no-template-target-blank': 'error',
      'vue/require-typed-ref': 'error',
      // 仅允许附带说明的 @ts-expect-error 抑制指令
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-ignore': true,
          'ts-nocheck': true,
          'ts-expect-error': 'allow-with-description',
          minimumDescriptionLength: 6,
        },
      ],
      '@typescript-eslint/no-unnecessary-type-assertion': 'error',
      '@typescript-eslint/require-await': 'error',
      // 函数复杂度与规模上限
      complexity: ['error', 15],
      'max-depth': ['error', 5],
      'max-params': ['error', 7],
      'max-lines-per-function': [
        'error',
        { max: 100, skipBlankLines: true, skipComments: true },
      ],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-param-reassign': 'error',
      'prefer-const': 'error',
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-implied-eval': 'error',
      'no-restricted-globals': [
        'error',
        { name: 'confirm', message: '用 useConfirm().ask()，它塞得下后果说明' },
        { name: 'alert', message: '用 useToast()' },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'TSEnumDeclaration',
          message:
            'enum 会生成运行时代码且与后端字符串枚举对不齐，用 const 联合类型',
        },
        {
          selector:
            "TSAsExpression > TSTypeReference > Identifier[name='unknown']",
          message: 'as unknown as 一律打回：它把两次类型检查一起关掉了',
        },
        {
          // 拦截非空字符串的 innerHTML 赋值
          selector:
            "AssignmentExpression[left.property.name='innerHTML']:not([right.value=''])",
          message: 'innerHTML 直接赋值是 XSS 落点，用文本节点或统一清洗函数',
        },
        {
          selector:
            "VariableDeclarator[id.type='ObjectPattern'][init.callee.name='reactive']",
          message: '解构 reactive 会丢响应性；默认用 ref',
        },
      ],
      'vue/multi-word-component-names': 'off',
      // 格式化规则交由 Prettier 处理
      'vue/max-attributes-per-line': 'off',
      'vue/singleline-html-element-content-newline': 'off',
      'vue/html-self-closing': 'off',
      'vue/html-indent': 'off',
      'vue/html-closing-bracket-newline': 'off',
      'vue/multiline-html-element-content-newline': 'off',
      // 可选 prop 不强制声明默认值
      'vue/require-default-prop': 'off',
      'no-console': 'error',
    },
  },
  {
    // Pinia store 文件按整文件行数上限约束
    files: ['**/stores/*.ts'],
    rules: {
      'max-lines-per-function': 'off',
      'max-lines': ['error', { max: 600, skipBlankLines: true }],
    },
  },
  {
    // Vue 单文件组件行数上限
    files: ['**/*.vue'],
    rules: { 'max-lines': ['error', { max: 700, skipBlankLines: true }] },
  },
  {
    // 测试文件放宽函数长度与单文件多组件约束
    files: ['**/*.{test,spec}.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      'max-lines-per-function': 'off',
      'vue/one-component-per-file': 'off',
    },
  },
  {
    // Storybook 示例文件放宽组件类型与函数长度约束
    files: ['**/stories/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
      'max-lines-per-function': 'off',
    },
  },
  {
    files: ['e2e/**/*.ts'],
    languageOptions: { parserOptions: { project: ['./e2e/tsconfig.json'] } },
  },
  {
    files: ['*.config.{ts,js}', 'vitest.config.ts', 'eslint.config.js'],
    languageOptions: { parserOptions: { project: null } },
    ...tseslint.configs.disableTypeChecked,
  },
)
