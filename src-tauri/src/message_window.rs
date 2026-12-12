//! 消息专用窗口（`HWND_MESSAGE`）：不显示、不参与窗口枚举，只用来接收全局热键、Raw Input 等消息。

use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, HWND_MESSAGE, RegisterClassW, WINDOW_EX_STYLE, WINDOW_STYLE, WNDCLASSW,
};
use windows_core::PCWSTR;

/// 用窗口类名 `class`（`w!` 字面量）和窗口过程 `wndproc` 创建消息专用窗口。消息由创建它的线程接收。
pub fn create(
    class: PCWSTR,
    wndproc: unsafe extern "system" fn(HWND, u32, WPARAM, LPARAM) -> LRESULT,
) -> windows_core::Result<HWND> {
    // SAFETY: `class` 是静态字符串，在窗口类的整个生命周期内有效；其余参数都是值。
    unsafe {
        let instance = GetModuleHandleW(None)?.into();
        let wc = WNDCLASSW {
            lpfnWndProc: Some(wndproc),
            hInstance: instance,
            lpszClassName: class,
            ..Default::default()
        };
        // 只在首次创建时注册一次，失败说明类已存在，交给 CreateWindowExW 判断。
        RegisterClassW(&wc);
        CreateWindowExW(
            WINDOW_EX_STYLE::default(),
            class,
            None,
            WINDOW_STYLE::default(),
            0,
            0,
            0,
            0,
            Some(HWND_MESSAGE),
            None,
            Some(instance),
            None,
        )
    }
}
