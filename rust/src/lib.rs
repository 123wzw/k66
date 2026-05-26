use napi::bindgen_prelude::*;
use napi::threadsafe_function::{ErrorStrategy, ThreadsafeFunction, ThreadsafeFunctionCallMode};
use once_cell::sync::OnceCell;
use std::sync::Mutex;
use windows::Win32::Foundation::*;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;
use windows::Win32::System::LibraryLoader::*;

struct MouseState {
    is_middle_down: bool,
    points: Vec<(i32, i32)>,
}

static MOUSE_STATE: OnceCell<Mutex<MouseState>> = OnceCell::new();
static mut TSFN: Option<ThreadsafeFunction<Vec<(i32, i32)>>> = None;
static mut HOOK_HANDLE: Option<HHOOK> = None;

fn get_mouse_state() -> &'static Mutex<MouseState> {
    MOUSE_STATE.get_or_init(|| {
        Mutex::new(MouseState {
            is_middle_down: false,
            points: Vec::new(),
        })
    })
}

unsafe extern "system" fn mouse_proc(code: i32, w_param: WPARAM, l_param: LPARAM) -> LRESULT {
    if code >= 0 {
        let mouse_data = &*(l_param.0 as *const MOUSEHOOKSTRUCT);
        let pt = mouse_data.pt;
        let state = get_mouse_state();
        let mut ms = state.lock().unwrap();

        match w_param.0 as u32 {
            WM_MBUTTONDOWN => {
                ms.is_middle_down = true;
                ms.points.clear();
                ms.points.push((pt.x, pt.y));
            }
            WM_MOUSEMOVE => {
                if ms.is_middle_down {
                    if let Some(last) = ms.points.last() {
                        let dx = (pt.x - last.0).abs();
                        let dy = (pt.y - last.1).abs();
                        if dx + dy >= 1 {
                            ms.points.push((pt.x, pt.y));
                        }
                    }
                }
            }
            WM_MBUTTONUP => {
                if ms.is_middle_down {
                    ms.is_middle_down = false;
                    let points: Vec<(i32, i32)> = ms.points.clone();
                    ms.points.clear();

                    if points.len() >= 3 {
                        if let Some(tsfn) = &TSFN {
                            let tsfn_clone = tsfn.clone();
                            std::thread::spawn(move || {
                                tsfn_clone.call(
                                    Ok(points),
                                    ThreadsafeFunctionCallMode::NonBlocking,
                                );
                            });
                        }
                    }
                }
            }
            _ => {}
        }
    }
    CallNextHookEx(HHOOK(0), code, w_param, l_param)
}

fn run_message_loop() {
    unsafe {
        let h_instance = GetModuleHandleA(None).unwrap();
        let hook = SetWindowsHookExA(WH_MOUSE_LL, Some(mouse_proc), h_instance, 0).unwrap();
        HOOK_HANDLE = Some(hook);

        let mut msg: MSG = std::mem::zeroed();
        loop {
            let ret = GetMessageA(&mut msg, None, 0, 0);
            if ret.0 == 0 {
                break;
            }
            if ret.0 == -1 {
                break;
            }
            TranslateMessage(&msg);
            DispatchMessageA(&msg);
        }

        if let Some(hook) = HOOK_HANDLE.take() {
            let _ = UnhookWindowsHookEx(hook);
        }
    }
}

#[napi]
pub fn start_mouse_hook(
    tsfn: ThreadsafeFunction<Vec<(i32, i32)>>,
) -> Result<()> {
    unsafe {
        TSFN = Some(tsfn);
    }
    std::thread::spawn(|| {
        run_message_loop();
    });
    Ok(())
}

#[napi]
pub fn stop_mouse_hook() -> Result<()> {
    unsafe {
        if let Some(hook) = HOOK_HANDLE.take() {
            PostThreadMessageW(0, WM_QUIT, WPARAM(0), LPARAM(0));
            let _ = UnhookWindowsHookEx(hook);
        }
    }
    Ok(())
}

#[napi]
pub fn move_file(source: String, dest_dir: String) -> Result<bool> {
    let source_path = std::path::Path::new(&source);
    let dest_dir_path = std::path::Path::new(&dest_dir);

    if !source_path.exists() {
        return Err(napi::Error::new(
            napi::Status::InvalidArg,
            format!("源文件不存在: {}", source),
        ));
    }

    std::fs::create_dir_all(dest_dir_path).map_err(|e| {
        napi::Error::new(
            napi::Status::GenericFailure,
            format!("创建目标文件夹失败: {}", e),
        )
    })?;

    let file_name = source_path.file_name().ok_or_else(|| {
        napi::Error::new(napi::Status::InvalidArg, "无效的源文件路径".to_string())
    })?;

    let mut dest_path = dest_dir_path.join(file_name);

    if dest_path.exists() {
        let stem = source_path.file_stem().unwrap_or_default();
        let ext = source_path.extension().unwrap_or_default();
        let timestamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let new_name = format!(
            "{}_{}.{}",
            stem.to_string_lossy(),
            timestamp,
            ext.to_string_lossy()
        );
        dest_path = dest_dir_path.join(new_name);
    }

    match std::fs::rename(source_path, &dest_path) {
        Ok(_) => Ok(true),
        Err(e) => {
            if e.raw_os_error() == Some(17) || e.raw_os_error() == Some(18) {
                std::fs::copy(source_path, &dest_path).map_err(|e| {
                    napi::Error::new(
                        napi::Status::GenericFailure,
                        format!("跨盘复制失败: {}", e),
                    )
                })?;
                std::fs::remove_file(source_path).map_err(|e| {
                    napi::Error::new(
                        napi::Status::GenericFailure,
                        format!("删除源文件失败: {}", e),
                    )
                })?;
                Ok(true)
            } else {
                Err(napi::Error::new(
                    napi::Status::GenericFailure,
                    format!("移动文件失败: {}", e),
                ))
            }
        }
    }
}

#[napi]
pub fn copy_file(source: String, dest_dir: String) -> Result<bool> {
    let source_path = std::path::Path::new(&source);
    let dest_dir_path = std::path::Path::new(&dest_dir);

    if !source_path.exists() {
        return Err(napi::Error::new(
            napi::Status::InvalidArg,
            format!("源文件不存在: {}", source),
        ));
    }

    std::fs::create_dir_all(dest_dir_path).map_err(|e| {
        napi::Error::new(
            napi::Status::GenericFailure,
            format!("创建目标文件夹失败: {}", e),
        )
    })?;

    let file_name = source_path.file_name().ok_or_else(|| {
        napi::Error::new(napi::Status::InvalidArg, "无效的源文件路径".to_string())
    })?;

    let mut dest_path = dest_dir_path.join(file_name);

    if dest_path.exists() {
        let stem = source_path.file_stem().unwrap_or_default();
        let ext = source_path.extension().unwrap_or_default();
        let timestamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let new_name = format!(
            "{}_{}.{}",
            stem.to_string_lossy(),
            timestamp,
            ext.to_string_lossy()
        );
        dest_path = dest_dir_path.join(new_name);
    }

    std::fs::copy(source_path, &dest_path).map_err(|e| {
        napi::Error::new(
            napi::Status::GenericFailure,
            format!("复制文件失败: {}", e),
        )
    })?;

    Ok(true)
}

#[napi]
pub fn get_folder_path_from_explorer() -> Result<Option<String>> {
    let result = std::process::Command::new("powershell")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            r#"
            $shell = New-Object -ComObject Shell.Application
            $windows = $shell.Windows()
            $explorer = $windows | Where-Object { $_.Name -eq '文件资源管理器' -or $_.Name -eq 'Windows Explorer' -or $_.Name -eq 'Explorer' } | Select-Object -First 1
            if ($explorer) {
                $items = $explorer.Document.SelectedItems()
                if ($items.Count -gt 0) {
                    $item = $items.Item(0)
                    Write-Output $item.Path
                }
            }
            "#,
        ])
        .output();

    match result {
        Ok(output) => {
            let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
            if stdout.is_empty() {
                Ok(None)
            } else {
                Ok(Some(stdout))
            }
        }
        Err(_) => Ok(None),
    }
}
