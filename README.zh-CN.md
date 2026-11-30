[English](README.md)|[中文](README.zh-CN.md)

# codetree

`tree` 展示目录的形状，`codetree` 展示目录里代码的形状：目录 → 文件 → 类、函数、方法，
一行一个实现，带行号、可见性和文档注释里的一句话用途；对单个文件，还会把它引用的类以
树的形式列出来，并标明解析到的文件。

只读；用 tree-sitter 解析源码，不依赖编译器或 language server；支持 TypeScript、TSX、
JavaScript/JSX、Python、Java、Kotlin、Go、Rust、C、C++、Dart、Swift。另有一个 grep 模式，
补齐读代码的另一半：按文本行搜索，参数与 grep 对齐。

```
src/main/java/com/acme/order/
└─ OrderService.java  (5 syms · 23 L · 9 refs)
   └─ cls public class OrderService extends BaseService implements OrderApi  :9-23  pub  "Places orders."
      ├─ field private final OrderRepo repo  :10  priv
      ├─ field private final Clock clock  :11  priv
      ├─ ctor public OrderService(OrderRepo repo, Clock clock)  :13-16  pub
      └─ meth public Order place(Cart cart, List<Item> items)  :19-22  pub  "Validates the cart, then writes the order."

references (9 total, 8 resolved, 1 external):
  ├─ imp   BaseService com.acme.base.BaseService  -> src/main/java/com/acme/base/BaseService.java
  ├─ imp   Clock com.acme.clock.Clock  -> src/main/java/com/acme/clock/Clock.java
  ├─ imp   List java.util.List  (external)
  ├─ imp   OrderRepo com.acme.repo.OrderRepo  -> src/main/java/com/acme/repo/OrderRepo.java
  ├─ impl  OrderApi  -> src/main/java/com/acme/order/OrderApi.java
  ├─ new   CartValidator  -> src/main/java/com/acme/order/CartValidator.java
  ├─ param Cart  -> src/main/java/com/acme/order/Cart.java
  ├─ param Item  -> src/main/java/com/acme/order/Item.java
  └─ ret   Order  -> src/main/java/com/acme/order/Order.java
[1 file · 5 symbols · java · 53 ms]
```

## 为什么

agent 的上下文是有预算的。`ls` 不说明用途，符号倾倒浪费 token，`grep` 一次只找一个名字。
codetree 用一棵紧凑的树回答三件事：有什么、每个实现做什么、它依赖谁。

## 快速开始

把下面这段交给你的 Agent：

```text
为这个项目配置 codetree：按 AGENTS.md 操作，验证 MCP server，把它加入我的客户端，CODETREE_ROOTS 设为本项目根目录，重载后确认 outline、read_file、search、grep、exports、imports、usages 工具可用。
```

或者自己跑：

```bash
npx -y @ringko-ai/codetree --print src
```

本地构建：

```bash
pnpm install
pnpm build
node dist/main.js --print src
```

## 深度

`--depth`（CLI）和 `depth`（MCP）控制目录展开几层：

```bash
codetree --depth 1 --print src      # 只看直接子项及其文件
codetree --depth 3 --print src      # 往下展开三层
```

每个展开的文件行都带引用数量，所以展开得越深，看到的文件越多，能查看的引用也越多。
把路径指向单个文件，引用会展开成树，并给出解析后的目标文件：

```bash
npx -y @ringko-ai/codetree --print src/main.ts
```

`depth` 范围 1–12（默认 3）；每次输出都受条目预算和字符预算约束，截断会在 footer 里说明。

## Grep

树回答“这里有什么”，grep 回答“这段文本在哪”。按行、覆盖整个仓库，参数和 grep 对齐：

```bash
codetree grep "place" src            # 正则，默认区分大小写
codetree grep -i -w "place" src      # 忽略大小写 + 整词
codetree grep -C 2 "TODO" .          # 前后各两行上下文
codetree grep -l "Cart" .            # 只列包含匹配的文件
codetree grep -c "Order" src         # 每个文件的匹配行数
codetree grep -F "operator(" src     # 按字面量匹配
codetree grep --include '*.java' "place" src
```

输出是 `path:line: text`；上下文行是 `path-line- text`，与 grep 一致。
`-m <n>` 限制匹配行数，`--exclude <glob>` 跳过文件，`--hidden` 包含隐藏项。
非法正则会返回可操作的错误；结果同样受字符预算约束。

## 导出与导入

两个模块级视图补上 outline 不直接回答的问题：

```text
exports  (1 file · 5 symbols · 1 re-export)
src/domain.ts
  :6  enum      State  State  "Order states."
  :12  type      OrderId  OrderId = string  "Identifier alias."
  :23  class     Repo  class Repo
  :3  via       CartValidator from "./order.js"  -> src/order.ts
```

```text
imports  (1 file · 3 imports)
src/domain.ts
  :1  imp   fs from "node:fs"  (external)
  :2  imp   Order as OrderModel from "./order.js"  -> src/order.ts
  :3  reexp CartValidator from "./order.js"  -> src/order.ts
```

- `exports` 列带导出标记的顶层声明，另把 `export … from` 标为 `via`
  （可用 `include_reexports: false` 关闭；`kinds` 只过滤声明）。支持
  `path`、`depth`、`include`、`exclude`、`languages`、`kinds`、`max_chars`。
- `imports` 复用抽取器的 references 和 `ProjectIndex`，输出原始 specifier 和
  解析到的目标文件。过滤参数：`resolved`（true/false）、`external`（true/false）、
  `dynamic`（true/false）、`include_reexports`（默认 true）。运行时依赖
  （`import()`、`require()`、`Class.forName`、`importlib.import_module`、`__import__`）
  标为 `dyn`。
- `group`（默认 true）把共享同一 specifier 和目标的导入合并成
  `{ a, b, c }` 一行，barrel 文件和 `node:fs` 尤其明显；需要逐符号视图时
  传 `group: false`。
- monorepo 导入按 `pnpm-workspace.yaml` / `package.json` 的 `workspaces`
  找到包目录，再按包的 `exports`/`main` 或 `tsconfig.json` 的
  `compilerOptions.paths` 解析；工作区包会显示为 `->` 目标，不再误标
  `(external)`。
- 两者都只读，与其它工具共用字符预算和 20 秒时间预算。

## 反向引用

`usages` 回答“谁用了这个符号”：

```text
usages "save"  (1 file · 1 reference)
src/service.ts
  :17  call  return this.repo.save(validator.check(cart) as Order);
```

- 类型位置（`field`、`param`、`ret`、`new`、`extends`、`implements`）通过导入表和
  工作区索引解析；用 `target` 可以把结果限制到某个文件。
- 调用点由抽取器收集、按名字匹配；不推断接收者类型，所以 `save` 会匹配所有
  `x.save(...)`。这是使用点查找，不是编译器级调用图。
- 支持 `include_calls`（默认 true）、`include_imports`（默认 false），以及
  `path`、`depth`、`include`、`exclude`、`languages`、`max_chars`。

## MCP 服务

codetree 是一个 stdio MCP server，任何支持 stdio 的 MCP 客户端都可以拉起它：

```json
{
  "mcpServers": {
    "codetree": {
      "command": "npx",
      "args": ["-y", "@ringko-ai/codetree"],
      "env": { "CODETREE_ROOTS": "/你的/项目/根目录" }
    }
  }
}
```

| 工具 | 用途 |
|------|------|
| `outline` | 目录或文件的实现树。目录按 `depth` 展开；单文件追加解析后的引用树。 |
| `read_file` | 带行号的源码，前缀是该文件的符号大纲；用 `start_line`/`end_line` 只读一个实现。 |
| `search` | 按名称/签名/文档查声明（默认），或按文本查源码行。 |
| `grep` | grep 风格文本搜索：字面量/正则、大小写、整词、上下文行、计数、只列文件名。 |
| `exports` | 只列文件或目录导出的顶层声明：行号、kind、名称、签名、用途；`export … from` 标为 `via`。 |
| `imports` | 列导入的原始 specifier 与解析到的目标文件；`export … from` 标为 `reexp`，运行时依赖标为 `dyn`；默认按模块聚合。 |
| `usages` | 反向查找符号名在哪些文件被引用或调用；`target` 可把解析结果限制到某个文件。 |

`outline` 常用参数：`path`、`depth`、`docs`、`kinds`、`languages`、`max_entries`、
`max_chars`、`references`（单文件引用树）。

## 引用解析

抽取基于 tree-sitter，解析基于名称索引，不经过编译器。

| 语言 | 引用写法 | 解析方式 |
|------|----------|----------|
| TypeScript / JavaScript | `./repo/order.js` | 相对文件查找，包含 `.js` → `.ts` 映射与 `index.*` |
| TypeScript / JavaScript | `react` | 标记为 `external` |
| Java | `com.acme.repo.OrderRepo` | 先按模块的 `src/main/java` 布局探测，再查工作区索引 |
| Kotlin | `com.acme.repo.OrderRepo` | 同样的探测方式；父类/接口来自 `:` 列表 |
| Python | `from app.models import Order` | 模块路径，按根目录与 `src/` 查找 |
| Go | `example.com/acme/repo` | 按 `go.mod` 的 module 路径，再按 root 下的路径后缀；标准库标记 external |
| Rust | `crate::repo::Order` | `src/repo.rs` 或 `src/repo/mod.rs`；`std::` 标记 external |
| C / C++ | `#include "order.h"` | 依次查文件目录、`include/`、`src/`、root；`<...>` 标记 external |
| Dart | `package:acme/models.dart` | `lib/models.dart`（再查 `lib/src/`）；`dart:` 标记 external |
| Swift | `import AcmeCore` | `Sources/AcmeCore/` 或 `AcmeCore.swift`；系统模块标记 external |

非导入引用（`extends`、`implements`、`field`、`param`、`ret`、`new`、`type`）先匹配
同文件导入表，再匹配同目录文件和工作区索引。简单名冲突时优先同包；解析不到就只打印
名字，不猜路径。

## 支持的语言

| Language id | 扩展名 |
|-------------|--------|
| `typescript` | `.ts`、`.mts`、`.cts`、`.d.ts` |
| `tsx` | `.tsx` |
| `javascript` | `.js`、`.mjs`、`.cjs`、`.jsx` |
| `python` | `.py`、`.pyw`、`.py3`、`.pyi` |
| `java` | `.java` |
| `kotlin` | `.kt`、`.kts` |
| `go` | `.go` |
| `rust` | `.rs` |
| `c` | `.c`、`.h` |
| `cpp` | `.cpp`、`.cxx`、`.cc`、`.c++`、`.hpp`、`.hxx`、`.hh`、`.h++` |
| `dart` | `.dart` |
| `swift` | `.swift` |

所有语法文件都是随包内置的 WASM，不需要安装编译器或 language server。

## 已知限制

- 引用解析是启发式的，不是语义解析：重载、泛型、路径别名不会经过编译器。
- 只有紧贴声明上方的文档注释会成为“用途”；没有注释时只显示签名。
- 工作区类索引懒加载，服务器运行期间新增/删除文件不会自动失效。
- 扫描从不跟随符号链接与 junction，路径必须落在配置的 root 内。
- 每个文件的引用数有上限（普通 outline 400 条，详细 `usages`/`exports` 查询
  4000 条）；发生截断时结果末尾会出现英文提示
  `... (reference limit reached; results may be incomplete; narrow the path or use grep)`。

## 开发

```bash
pnpm typecheck    # src + tests，期望 0 诊断
bun test          # 基于 tests/fixtures 的抽取、解析与工具测试
```

## 许可证

Apache-2.0。
