<h1 align="center">更优雅的音量控制器</h1>

<p align="center">
  Windows 11 托盘音量工具，可以单独调应用音量，在任务栏上滚滚轮调总音量
</p>

<p align="center">
  <a href="../../releases/latest">下载</a> ·
  <a href="../../issues">反馈问题</a> ·
  <a href="https://space.bilibili.com/321201613">B 站主页</a>
</p>

Win11 想单独调某个应用的音量，得先打开快速设置，点音量旁边的小箭头，再翻到最下面找音量合成器。用这个工具，点一下托盘图标就能看到所有应用的音量；鼠标放在任务栏上滚滚轮，可以直接调总音量。

另外还能把声音太小的应用放大到 100% 以上，把太吵的应用再调低一点，或者让某些应用切到后台时自动静音。

## 截图

<p align="center">
  <img src="image/README/主窗口.png" alt="主窗口" width="600"><br>
  主窗口显示的内容可逐项隐藏，最简只留音量条
</p>

<p align="center">
  <img src="image/README/增幅器.png" alt="增幅器" width="600"><br>
  增幅器（Beta）放大太小声的应用，音量减小把太响的应用再调低
</p>

<p align="center">
  <img src="image/README/快速入门.png" alt="快速入门" width="600"><br>
  第一次启动时先选要用的功能，再逐个设置
</p>

<p align="center">
  <img src="image/README/快速入门-直接可用.png" alt="快速入门-直接可用" width="380"><br>
  置顶、分组、音量场景等功能，右键应用即可使用
</p>

<p align="center">
  <img src="image/README/强调色.png" alt="强调色" width="600"><br>
  强调色可跟随系统，也可自选
</p>

<p align="center">
  <img src="image/README/深色主题.png" alt="深色主题" width="600"><br>
  深色主题，圆角、字号、界面密度可调
</p>

## 功能

- 单独调整每个应用的音量或静音，与系统音量合成器实时同步，可查看应用的进程名、路径等详情；另选了输出设备的应用也会显示
- 在托盘图标或任务栏上滚动滚轮调整总音量，中键单击托盘图标静音
- 按住设定的键滚动滚轮，在任何位置调节总音量或前台应用的音量，全屏时无需切回桌面
- 滚轮和快捷键调音量时可显示 Windows 音量浮层、播放提示音；点击音量条、静音时音量平滑渐变
- 增幅器（Beta）：将单个应用或所有应用放大到 100% 以上，默认最高 10 倍，可放开到 1000 倍
- 音量减小：将指定应用或所有应用的音量按比例调低
- 后台静音：名单中的应用切到后台时自动静音或调低，切回前台后恢复
- 切换输出设备，常用设备可固定为按钮快捷切换
- 全局快捷键：打开 / 收起窗口、打开设置、切换到下一个常用设备、增大总音量、减小总音量、静音、麦克风静音（Beta）
- 应用可置顶、隐藏、重命名、分组，保存为场景
- 记录发声过的应用，未运行时也能在设置中查看详情、提前置顶或隐藏
- 外观可调：主题、强调色、字体、圆角、字号、界面密度、滑块样式、弹出动画，提供极简 / 简洁 / 标准 / 详细四档预设；主窗口显示的内容可逐项隐藏
- 第一次启动时显示快速入门，先选要用的功能，再逐个设置（可在“设置 › 关于”重新打开）
- 每 30 天检查一次新版本，仅提示，不自动下载（可关闭）
- 后台占用低，窗口收起后可释放界面，减少内存占用

## 安装

在 [Releases](../../releases/latest) 下载安装包（`*setup.exe`），支持 Windows 11 x64。

第一次运行可能弹出“Windows 已保护你的电脑”，点“更多信息”→“仍要运行”即可。

## 使用

| 操作           | 效果                                     |
| -------------- | ---------------------------------------- |
| 左键托盘图标   | 打开 / 收起窗口                          |
| 托盘图标上滚轮 | 调总音量                                 |
| 按住设定的键 + 滚轮 | 在任何位置调总音量或前台应用音量 |
| 右键托盘图标   | 静音、麦克风静音、切换输出设备、打开 Windows 声音设置等 |
| 中键托盘图标   | 静音                                     |
| 点击总音量     | 切换输出设备（显示常用设备时直接点设备按钮） |
| 右键应用       | 置顶、分组、隐藏、重命名等               |
| 点击应用       | 显示进程名、路径等详情                   |

### 更新与设置

更新时直接运行新的安装包覆盖安装，设置会保留。

设置保存在程序目录的 `settings.json`。目录不能写入时（比如在 Program Files 里）存到 `%APPDATA%\com.floooint.volumemixer\`。

### 内存占用

窗口打开时 WebView2 约占 200 到 400 MB 内存。
默认的智能模式会在窗口收起 60 秒后释放界面，回到 20 到 40 MB；
时间可以在设置中调整，也可以改为“常驻”（不释放，打开最快）或“省内存”（收起立即释放）。

## 已知问题

- 副屏任务栏未测试
- 部分游戏或应用在前台时会拦截滚轮，任务栏滚轮不起作用
- 以管理员身份运行的游戏（如星布谷地）在前台时，按住键 + 滚轮不起作用
- 后台静音、按住键 + 滚轮调前台应用音量，对 UWP 应用（如“媒体播放器”）未测试
- 增幅器（以下未验证）：
  - 应用停止出声后再出声，开头一小段可能很小声，提示音这类短声音可能整段都很小
  - 应用自己也会改音量合成器里的音量时（有些播放器、游戏会这样），应用里的音量滑块可能显示压低后的值，或声音忽大忽小
  - 一个应用同时在两个输出设备上出声时，只在其中一个设备上放大

## 构建

需要 Node.js 24、pnpm 12、Rust stable 和 Visual Studio Build Tools（C++），详见 [agent.md](agent.md)。

```text
pnpm install
pnpm tauri dev      # 开发
pnpm tauri build    # 打包，安装包输出在 src-tauri/target/release/bundle/nsis/
```

发布用的安装包由 GitHub Actions 构建。

基于 Tauri 2 + React，后端用 Rust 通过 windows-rs 调用 Core Audio。

## 致谢

用到的开源项目：

- [Tauri](https://tauri.app)：应用框架（MIT / Apache-2.0）
- [React](https://react.dev)：界面（MIT）
- [TypeScript](https://www.typescriptlang.org)：前端语言（Apache-2.0）
- [Tailwind CSS](https://tailwindcss.com)：样式（MIT）
- [Motion](https://motion.dev)：动画（MIT）
- [Zustand](https://github.com/pmndrs/zustand)：状态管理（MIT）
- [Radix UI](https://www.radix-ui.com)：基础组件（MIT）
- [Animate UI](https://animate-ui.com)：动画图标与组件（MIT + Commons Clause）
- [shadcn/ui](https://ui.shadcn.com)：组件样式（MIT）
- [Lucide](https://lucide.dev)：图标（ISC）
- [windows-rs](https://github.com/microsoft/windows-rs)：调用 Windows Core Audio（MIT / Apache-2.0）
- [tauri-specta](https://github.com/specta-rs/tauri-specta)：前后端类型生成（MIT）
- [Allo](https://github.com/joshpuckett/allo)：英文字体（OFL-1.1）
- [UI Moments](https://github.com/guanmo-ai/ui-moments)：观默（Guanmo），档位滑块与设备切换的动效参考（MIT）
- 开关的样式来自 Uiverse.io 上 [vinodjangid07](https://uiverse.io/vinodjangid07/moody-rabbit-65) 和 [Galahhad](https://uiverse.io/Galahhad/happy-warthog-87) 的作品（MIT）

参考过做法的项目：

- [EarTrumpet](https://github.com/File-New-Project/EarTrumpet)：显示系统音量浮层与托盘滚轮
- [Windhawk · taskbar-volume-control](https://windhawk.net/mods/taskbar-volume-control)：显示系统音量浮层与托盘滚轮

## 许可证

[MIT](LICENSE)。`src/components/animate-ui/` 和 `src/hooks/use-is-in-view.tsx` 来自 Animate UI，适用 [MIT + Commons Clause](src/components/animate-ui/LICENSE.md)，不能单独出售或再分发。
