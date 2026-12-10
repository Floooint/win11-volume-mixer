# 开发环境与规范

本项目使用 Tauri 2 + React + TypeScript + Rust

动手前先阅读：[项目说明](docs/readme.md)、[架构设计](docs/architecture.md)、[开发路线](docs/roadmap.md)、[待办](docs/todo.md)。

具体任务、待修问题和待实测项记在 todo.md；功能完成或做出取舍决定时更新 roadmap.md。

## 开发环境

| 工具                           | 要求                                   | 本机版本（2026-09-28） |
| ------------------------------ | -------------------------------------- | ---------------------- |
| Node.js                        | 24（见`.node-version`）              | v24.16.0               |
| pnpm                           | 12.x                                   | 12.6.0                 |
| Rust 工具链                    | stable，`x86_64-pc-windows-msvc`     | 1.98.1                 |
| Visual Studio Build Tools 2022 | `VCTools` 工作负载（含 Windows SDK） | 17.14.41               |
| WebView2 Runtime               | Windows 11 自带                        | 自带                   |
| Git                            | 任意较新版本                           | 2.45.1                 |

安装方式（本机实际使用）：

```text
npm install -g pnpm
winget install --id Rustlang.Rustup
winget install --id Microsoft.VisualStudio.2022.BuildTools --override "--wait --passive --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

- Node 安装在 `C:\Program Files` 时，`corepack enable` 需要管理员权限，因此改用 npm 全局安装 pnpm（装在用户目录）。
- 安装 VS Build Tools 时需要在 UAC 弹窗中确认，否则会以 `0x8013153B`（已取消）失败。
- 安装 Rust 后，需**完全退出 VS Code 再重新打开**，`~/.cargo/bin` 才会出现在终端的 PATH 中。若仍找不到 `cargo`，说明资源管理器未收到环境变量更新通知，注销并重新登录 Windows 即可（或广播一次 `WM_SETTINGCHANGE`）。可用 `Win + R` → `cmd` → `where cargo` 检查。
- Node 版本管理工具（fnm / Volta）可选，会读取 `.node-version` 自动切换。

版本固定方式：

- Node：根目录 `.node-version`。
- pnpm：`package.json` 的 `packageManager` 字段。
- Rust：根目录 `rust-toolchain.toml`（首次在项目内运行 `cargo` 时，rustup 会自动下载该版本）。

## 依赖管理

- 前端依赖通过 `package.json` 和 `pnpm-lock.yaml` 管理。
- Rust 依赖通过 `src-tauri/Cargo.toml` 和 `src-tauri/Cargo.lock` 管理。
- 提交锁文件；不提交 `node_modules/`、`target/` 和构建产物（见 `.gitignore`）。
- 新增依赖前先确认必要性，并在 [技术栈](docs/tech_stack.md) 中登记。

## 编码规范

### 通用

- 文件使用 UTF-8、LF 换行（见 `.editorconfig`、`.gitattributes`）。
- 界面文案使用中文；代码标识符使用英文。
- 所有界面文案写在 `src/strings.json`，代码中不直接写界面文字：前端用 `t.xxx`（`src/lib/strings.ts`），后端用 `crate::strings::t()`（`src-tauri/src/strings.rs`，只声明后端用到的字段）。同一句话只放一个变量，多处使用时引用同一个。带变量的文案用 `{name}` 占位，前端 `fmt`、后端 `strings::fmt` 填入。设置项的标题、说明和问号提示、运行模式说明、赞助文案支持 `[warn]文字[/]` 这类样式标记（`b`、`i`、`accent`、`warn`、`danger`、`muted`、`badge`、`rainbow`、`wave`，见 `src/components/RichText.tsx`），其他位置按原样显示。开发日志（`eprintln!`、`console.error`、打开计时）不算界面文案，仍写在代码中。文案在编译时嵌入程序，改完需重新构建。
- 注释说明“为什么”，不重复代码本身。

### Rust

- 使用 `cargo fmt` 格式化，`cargo clippy` 无警告。
- 所有 COM 调用只放在 `audio/` 模块的音频线程中，遵守 [架构设计](docs/architecture.md) 中的线程规则。
- `unsafe` 块尽量小，并注释其安全前提。
- 返回前端的错误统一使用 `AppError`，不使用 `unwrap()` 处理可能失败的系统调用。

### TypeScript / React

- 开启 `strict`。
- 前后端类型只使用 tauri-specta 生成的 `src/bindings.ts`，不手写重复类型。
- 组件只负责展示和交互，状态与后端通信放在 Zustand store 中。

### 界面统一规范

**总原则：项目里已有实现的，照已有的写。** 动手前先在 `src/components/`、`src/lib/` 里找有没有现成的组件或写法，有就直接用，不另写一份相似的，也不在使用处单独改样式。需要改外观或行为时，改那个公用组件本身，让所有用到的地方一起变；确实要和现有做法不同时，先向用户说明。

设置控件选型（组件在 `src/components/SettingControls.tsx`）：

| 情况 | 控件 |
| --- | --- |
| 只有“开 / 关”两种状态（启用或停用某个功能） | `Switch`（打开时为强调色） |
| 2～3 个选项；或只有两种状态，但各有名字、直接显示比“开 / 关”更好懂（如 显示 / 隐藏、左 / 右） | `NotchSlider` 档位滑块 |
| 多于 3 个选项，或选项文字较长、需要图标 | `Select` 下拉 |
| 连续数值 | `Slider`；有几个常用值时用 `PresetSlider` |
| 整数 / 快捷键 / 颜色 | `NumberInput` / `ShortcutInput` / `ColorPicker` |

设置页结构：

- 一组设置用 `SettingsGroup`，每项用 `SettingRow`（卡片、左侧图标），值不是默认值时用 `onReset` / `isDefault` 显示“恢复默认”。
- 依赖上一项的设置放在它的 `sub` 里，用 `SubSettings` 包起来。上一项关闭时折叠收起，不置灰：`sub` 一直传，用 `subOpen={开关的值}` 控制展开 / 折叠（带高度动画），参考输出设备页“显示输出设备”、增幅与减小页。只有“开着但暂时不能改”这类需要说明原因的情况（如图标和名称至少显示一项）才用 `disabled="原因"` 置灰。属于某个开关的应用名单（增幅器、音量减小、后台静音）也放进它的 `sub`，做成一行 `SettingRow`、名单放 `below`，不另起一组，免得看成另一个功能（2026-12-10 用户决定）。
- 不是单项设置的内容（应用列表、设备列表）用 `SettingsCard`。
- 一眼要看到的说明放 `description`，复杂或少用的放 `help`（问号提示）。

提示与文字：

- 悬停提示用 `Tooltip`，不用原生 `title`。图标按钮用 `IconButton`（自带提示、悬停图标动画和按压波纹）。
- 一行可能放不下的文字用 `OverflowText`：按“外观 › 文本溢出”显示跑马灯或省略号，悬停显示全文；不自己写 `truncate`。

交互反馈：

- 可点击的按钮、卡片里放 `Ripple` 按压波纹，父元素加 `relative isolate`。
- 展开 / 折叠用 `Expand`（高度动画，窗口高度跟着变）。
- 删除、解散、清空这类操作做完后用 `useUndoStore().show` 给 5 秒撤销提示；必须先确认的操作用 `ConfirmDialog`（焦点默认在“取消”）。
- 加载中用 `Skeleton` 占位；会变化的数字用 `RollingNumber`。
- 右键菜单用 `data-menu={menuData([...])}`（`src/lib/context-menu.ts`）交给后端弹系统菜单，不自己画。

动效：

- 代码播放的动画先查 `reducedMotion()`（`src/lib/motion.ts`）；CSS 过渡加 `motion-safe:`。
- 滑块到头的弹性用 `useElasticEdge` + `STRETCH_CLASS`（`src/lib/elastic.ts`）；拖柄回弹用 `useSliderSpring`；档位切换回弹曲线用 `NOTCH_SPRING`。

键盘：

- ← / → 调值；↑ / ↓ 在同类项之间移动焦点，同类项加 `data-nav`，问号、恢复默认按钮加 `data-nav-skip`（见 `src/lib/keyboard-nav.ts`）。
- 焦点环统一写 `focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none`。

颜色、字号、图标：

- 颜色只用主题变量：强调色 `primary`（跟随系统强调色或用户选择）、警告 `warning`、危险 `destructive`，不写死颜色。
- 11px 小字用 `text-11`（跟着字体缩放）；卡片内边距用 `py-card` 等（跟着“界面密度”）。
- 悬停时要动的图标用 animate-ui 图标（`src/components/animate-ui/icons/`，用 shadcn CLI 添加）；静态图标用 `lucide-react`。

## 开发命令

在项目根目录执行：

```text
pnpm install          # 安装前端依赖
pnpm tauri dev        # 启动开发模式（首次需编译 Rust 依赖，约 2–5 分钟）
pnpm tauri build      # 构建 NSIS 安装包
pnpm tauri build --no-bundle  # 只构建可直接双击运行的 exe（src-tauri/target/release/）
pnpm typecheck        # 前端类型检查
```

⚠️ 构建 release 版必须用 `pnpm tauri build`，**不要直接用 `cargo build --release`**：后者不会打包前端，程序运行时会去连开发服务器 `localhost:1420`，界面显示“拒绝连接”。构建前需先从托盘退出正在运行的程序，否则 exe 被占用，构建失败。

在 `src-tauri/` 下执行：

```text
cargo fmt
cargo clippy
cargo test
```

添加 UI 组件（组件源码会复制到 `src/components/ui/`）：

```text
pnpm dlx shadcn@latest add @animate-ui/<组件名>   # Animate UI 组件
pnpm dlx shadcn@latest add <组件名>               # shadcn/ui 组件
```

## 目录结构

```text
src/                  React 前端
  components/ui/      通过 shadcn CLI 添加的组件（可修改）
  lib/utils.ts        cn() 工具函数
  index.css           Tailwind 与主题变量
src-tauri/            Tauri / Rust 后端
prototypes/audio-cli/ 阶段 1 音频原型（参考实现，不参与打包）
docs/                 项目文档（仅本地保留，已在 .gitignore 中排除，不上传）
```

## 验证流程

提交前至少完成：

1. `cargo fmt --check`、`cargo clippy`、`cargo test` 通过。
2. 前端类型检查和 lint 通过。
3. 涉及音频逻辑时，手动对照系统音量合成器验证：调节、静音、外部修改同步、切换输出设备。

## 发布新版本

安装包由 GitHub Actions 构建（[.github/workflows/release.yml](.github/workflows/release.yml)），本地不需要打包。

版本号规则：`主版本.次版本.修订号`。只修 bug 加修订号（0.2.0 → 0.2.1），加新功能加次版本号（0.2.1 → 0.3.0）。

1. 确认要发布的改动都已提交，并通过上面的验证流程。
2. 改版本号，以下几处必须一致：
   - `package.json` 的 `"version"`
   - `src-tauri/tauri.conf.json` 的 `"version"`（关于页显示的版本号取自这里）
   - `src-tauri/Cargo.toml` 的 `version`，改完在 `src-tauri/` 下运行一次 `cargo check`，让 `Cargo.lock` 跟着更新
3. 提交。`git commit -am` 只提交已跟踪的文件，新建的源码文件要先 `git add`，漏掉会让 GitHub 上的构建失败。先用 `git status` 查看，确认没有未跟踪的源码文件（`??` 开头）后再提交：

   ```text
   git status
   git add <新建的文件>
   git commit -am "chore: 版本 X.Y.Z"
   ```
4. 打标签并推送，推送标签后开始自动构建：

   ```text
   git tag vX.Y.Z
   git push origin main
   git push origin vX.Y.Z
   ```

5. 在 GitHub 仓库的 Actions 页面等待“发布”流程完成（约 10–15 分钟）。流程会检查标签与 `tauri.conf.json` 中的版本号是否一致，再运行类型检查、单元测试并构建。
6. 在 Releases 页面打开自动创建的草稿：检查附件里是否有安装包 `*_x64-setup.exe`，补充更新说明（面向用户，写清新功能和修复了什么），点“Publish release”发布。
7. 上传蓝奏云时，把 exe 先打成压缩包再上传，直接传 exe 下载后容易被报毒。

注意：

- 标签一旦推送就不要再移动或删除重建，发现问题直接发下一个修订版本。
- 构建失败时，在 Actions 中打开失败的运行记录查看日志，修复后删除远程和本地的标签（`git push origin :refs/tags/vX.Y.Z`、`git tag -d vX.Y.Z`），再从第 4 步重新开始。这是唯一允许重建标签的情况：版本还没有发布。
- 想在发布前确认能否构建成功，可在 Actions 页面选择“发布”流程，点“Run workflow”手动运行。手动运行不创建 Release，构建好的文件在运行记录的 Artifacts 中下载。
- 程序没有自动更新：用户重新运行新的安装包即可覆盖安装，设置保留。

## 文档编码

- 所有 Markdown 文件使用 UTF-8 编码。
- 写入中文时避免经过未配置 UTF-8 的命令行管道。
- 写入后重新读取文件，确认中文未被替换为问号或乱码。
