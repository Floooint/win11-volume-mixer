<h1 align="center">更优雅的音量控制器</h1>

<p align="center">
  支持任务栏滚轮调节音量大小的 Windows 11 托盘音量控制工具
</p>

<p align="center">
  <a href="../../releases/latest">下载</a> ·
  <a href="../../issues">反馈问题</a> ·
  <a href="https://space.bilibili.com/321201613">B 站主页</a>
</p>

Win11 想单独调某个应用的音量，要点开快速设置、点小箭头、再往下翻到音量合成器。这个工具点一下托盘图标就能看到所有应用，直接调。

## 截图

<p align="center">
  <img src="image/README/管理历史应用.png" alt="管理历史应用" width="600"><br>
  管理历史应用（可在设置中关闭）
</p>

<p align="center">
  <img src="image/README/隐藏标题.png" alt="隐藏标题" width="600"><br>
  极简
</p>

<p align="center">
  <img src="image/README/输出设备.png" alt="输出设备" width="600"><br>
  输出设备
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

窗口打开时 WebView2 约占 200~400 MB 内存。
默认的智能模式会在窗口收起 60 秒后释放界面，回到 20~40 MB；
时间可以在设置中调整，也可以改为“常驻”（不释放，打开最快）或“省内存”（收起立即释放）。

## 已知问题

- 副屏任务栏未测试
- 部分游戏或应用在前台时会拦截滚轮，任务栏滚轮不起作用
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
pnpm tauri build    # 打包，输出在 src-tauri/target/release/
```

基于 Tauri 2 + React，后端用 Rust 通过 windows-rs 调用 Core Audio。

## 致谢

[Tauri](https://tauri.app)、[Animate UI](https://animate-ui.com)、[Radix UI](https://www.radix-ui.com)、[windows-rs](https://github.com/microsoft/windows-rs)，以及参考了 [EarTrumpet](https://github.com/File-New-Project/EarTrumpet) 和 [Windhawk](https://windhawk.net) 的实现思路。

## 许可证

[MIT](LICENSE)。`src/components/animate-ui/` 和 `src/hooks/use-is-in-view.tsx` 来自 Animate UI，适用 [MIT + Commons Clause](src/components/animate-ui/LICENSE.md)，不能单独出售或再分发。
