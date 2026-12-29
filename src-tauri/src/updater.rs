#[cfg(target_os = "windows")]
use std::fs;
#[cfg(target_os = "windows")]
use std::io::Write;
#[cfg(target_os = "windows")]
use std::path::{Path, PathBuf};
#[cfg(target_os = "windows")]
use tauri::{Emitter as _, Manager as _};

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDownloadProgress {
    downloaded: u64,
    total: Option<u64>,
    percent: Option<u8>,
    file_name: String,
}

fn validate_update_url(url: &str) -> Result<(), String> {
    let Some(rest) = url.strip_prefix("https://") else {
        return Err("Update download URL must use HTTPS".to_string());
    };
    let host = rest
        .split(['/', '?', '#'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    // 官方 GitHub 资源域名
    let github_hosts = [
        "github.com",
        "objects.githubusercontent.com",
        "github-releases.githubusercontent.com",
        "release-assets.githubusercontent.com",
    ];
    // 国内加速镜像：在原始 GitHub 地址前拼接代理前缀，避免用户自备代理。
    // 这些域名只允许作为「前缀」，因此继续校验其后必须跟着一个 GitHub 资源地址。
    let accelerator_hosts = ["ghfast.top", "gh-proxy.com", "ghproxy.net"];

    if github_hosts.contains(&host.as_str()) {
        return Ok(());
    }
    if accelerator_hosts.contains(&host.as_str()) {
        let after_host = rest.split_once('/').map(|(_, tail)| tail).unwrap_or("");
        let inner = after_host.trim_start_matches('/');
        if !inner.starts_with("https://") {
            return Err(
                "Accelerated update URL must embed a full https GitHub URL".to_string(),
            );
        }
        let inner_rest = &inner["https://".len()..];
        let inner_host = inner_rest
            .split(['/', '?', '#'])
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        if !github_hosts.contains(&inner_host.as_str()) {
            return Err(
                "Accelerated update URL must point at a supported GitHub asset".to_string(),
            );
        }
        return Ok(());
    }
    Err("Update download URL is not a supported GitHub asset URL".to_string())
}

fn safe_update_file_name(file_name: &str) -> Result<String, String> {
    let name = file_name.rsplit(['/', '\\']).next().unwrap_or("").trim();
    if name.is_empty()
        || name == "."
        || name == ".."
        || !name.to_ascii_lowercase().ends_with("-setup.exe")
    {
        return Err("Invalid update installer file name".to_string());
    }
    if !name
        .chars()
        .all(|character| !character.is_control() && !r#"<>:"/\|?*"#.contains(character))
    {
        return Err("Update installer file name contains unsafe characters".to_string());
    }
    Ok(name.to_string())
}

#[cfg(target_os = "windows")]
static PREPARED_UPDATE: std::sync::Mutex<Option<(PathBuf, PathBuf)>> = std::sync::Mutex::new(None);

#[tauri::command]
pub async fn download_and_install_update(
    app: tauri::AppHandle,
    url: String,
    file_name: String,
) -> Result<(), String> {
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, url, file_name);
        return Err("Automatic installation is supported only on Windows desktop".to_string());
    }

    #[cfg(target_os = "windows")]
    {
        validate_update_url(&url)?;
        let safe_name = safe_update_file_name(&file_name)?;
        let executable =
            std::env::current_exe().map_err(|error| format!("无法获取当前程序路径：{error}"))?;
        let install_directory = executable
            .parent()
            .ok_or_else(|| "无法获取当前安装目录".to_string())?;
        if !install_directory.join("uninstall.exe").is_file() {
            return Err("当前运行的是便携版或开发版，自动安装不会替换此文件。请使用 Release 中的 *-setup.exe 安装版，并从安装后生成的快捷方式启动。".to_string());
        }
        // 优先保存到用户「下载」目录，方便安装失败时手动找到安装包
        let save_dir = app
            .path()
            .download_dir()
            .or_else(|_| app.path().temp_dir())
            .map_err(|error| format!("无法获取下载目录：{error}"))?;
        fs::create_dir_all(&save_dir).map_err(|error| format!("无法创建下载目录：{error}"))?;
        let target = save_dir.join(&safe_name);
        // 先写入 .part 临时文件，下载完成后再重命名，避免残留半截安装包
        let partial = save_dir.join(format!("{safe_name}.part"));

        let response = reqwest::Client::new()
            .get(&url)
            .header("Accept", "application/octet-stream")
            .header("User-Agent", "exam-desktop-updater")
            .send()
            .await
            .map_err(|error| format!("Update download failed: {error}"))?;
        if !response.status().is_success() {
            return Err(format!(
                "Update download failed (HTTP {})",
                response.status()
            ));
        }

        let total = response.content_length();
        let mut downloaded = 0_u64;
        let mut output =
            fs::File::create(&partial).map_err(|error| format!("无法创建更新文件：{error}"))?;
        let emit_progress = |downloaded: u64, percent: Option<u8>| {
            let _ = app.emit(
                "update-download-progress",
                UpdateDownloadProgress {
                    downloaded,
                    total,
                    percent,
                    file_name: safe_name.clone(),
                },
            );
        };
        emit_progress(0, total.map(|_| 0));

        // 只在百分比变化（或未知总大小时每 1 MB）时上报，避免每个网络分片都推送一次事件
        let mut last_percent: Option<u8> = Some(0);
        let mut last_reported_bytes = 0_u64;
        let mut response = response;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|error| format!("读取更新数据失败：{error}"))?
        {
            output
                .write_all(&chunk)
                .map_err(|error| format!("保存更新文件失败：{error}"))?;
            downloaded += chunk.len() as u64;
            match total {
                Some(size) => {
                    let percent = if size == 0 {
                        100
                    } else {
                        (downloaded.saturating_mul(100) / size).min(100) as u8
                    };
                    if last_percent != Some(percent) {
                        last_percent = Some(percent);
                        emit_progress(downloaded, Some(percent));
                    }
                }
                None => {
                    if downloaded - last_reported_bytes >= 1024 * 1024 {
                        last_reported_bytes = downloaded;
                        emit_progress(downloaded, None);
                    }
                }
            }
        }
        output
            .flush()
            .map_err(|error| format!("写入更新文件失败：{error}"))?;
        drop(output);
        if downloaded == 0 || total.is_some_and(|size| size != downloaded) {
            return Err("更新安装包下载不完整，请重试".to_string());
        }
        if total.is_none() {
            emit_progress(downloaded, None);
        }

        if target.exists() {
            let _ = fs::remove_file(&target);
        }
        fs::rename(&partial, &target).map_err(|error| format!("无法保存更新安装包：{error}"))?;

        *PREPARED_UPDATE.lock().map_err(|e| e.to_string())? = Some((target, install_directory.to_path_buf()));
        Ok(())
    }
}

/// Frontend calls this only after its final notebook and learning writes finish.
/// The path is held by Rust, never supplied as an arbitrary executable by JS.
#[tauri::command]
pub fn install_prepared_update(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        Err("Automatic installation is supported only on Windows desktop".into())
    }
    #[cfg(target_os = "windows")]
    {
        let prepared = PREPARED_UPDATE.lock().map_err(|e| e.to_string())?;
        let (target, install_directory) = prepared.as_ref().ok_or("没有已下载并验证的更新安装包")?;
        let _ = app.emit("update-install-starting", target.to_string_lossy().into_owned());
        launch_installer(target, install_directory).map_err(|error| {
            format!(
                "{error}。安装包已保存到：{}，可手动运行安装",
                target.display()
            )
        })?;
        app.exit(0);
        Ok(())
    }
}

/// 通过 ShellExecuteW 启动安装包。
///
/// 安装包是 perMachine 模式，清单要求管理员权限；`Command::spawn`（CreateProcess）
/// 遇到需要提权的程序会直接失败（ERROR_ELEVATION_REQUIRED），而 ShellExecute
/// 会正常弹出 UAC 确认。`/P` 为被动模式（只显示进度、无需点击），`/R` 让安装完成后自动重启应用。
#[cfg(target_os = "windows")]
fn launch_installer(path: &Path, install_directory: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    fn wide(value: &std::ffi::OsStr) -> Vec<u16> {
        value.encode_wide().chain(std::iter::once(0)).collect()
    }

    let operation = wide("open".as_ref());
    let file = wide(path.as_os_str());
    let mut arguments = std::ffi::OsString::from("/UPDATE /P /R /D=");
    arguments.push(install_directory);
    let parameters = wide(&arguments);
    let directory = path.parent().map(|dir| wide(dir.as_os_str()));

    // SAFETY: 所有字符串都是以 0 结尾的 UTF-16 缓冲区，在调用期间保持存活
    let result = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            operation.as_ptr(),
            file.as_ptr(),
            parameters.as_ptr(),
            directory
                .as_ref()
                .map_or(std::ptr::null(), |dir| dir.as_ptr()),
            SW_SHOWNORMAL,
        )
    };
    // ShellExecuteW 返回值大于 32 表示成功
    let code = result as isize;
    if code > 32 {
        Ok(())
    } else if code == 5 {
        Err("已取消管理员授权，更新未安装".to_string())
    } else {
        Err(format!("无法启动更新安装程序（错误码 {code}）"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_url_accepts_official_github_assets() {
        for url in [
            "https://github.com/ssk-shandm/Biejuan/releases/download/v0.2.4/biejuan_0.2.4_x64-setup.exe",
            "https://objects.githubusercontent.com/some/path/installer-setup.exe",
            "https://release-assets.githubusercontent.com/some/path/installer-setup.exe",
        ] {
            assert!(validate_update_url(url).is_ok(), "{url}");
        }
    }

    #[test]
    fn update_url_accepts_accelerated_mirror_prefixes() {
        // 国内镜像：前缀 + 完整 GitHub 地址，普通用户无需自备代理
        for url in [
            "https://ghfast.top/https://github.com/ssk-shandm/Biejuan/releases/download/v0.2.4/biejuan_0.2.4_x64-setup.exe",
            "https://gh-proxy.com/https://github.com/ssk-shandm/Biejuan/releases/download/v0.2.4/biejuan_0.2.4_x64-setup.exe",
            "https://ghproxy.net/https://github.com/ssk-shandm/Biejuan/releases/download/v0.2.4/biejuan_0.2.4_x64-setup.exe",
        ] {
            assert!(validate_update_url(url).is_ok(), "{url}");
        }
    }

    #[test]
    fn update_url_rejects_unsafe_or_malformed_urls() {
        for url in [
            // 非 HTTPS
            "http://github.com/ssk-shandm/Biejuan/releases/download/v1/a-setup.exe",
            // 未授权主机
            "https://evil.example.com/biejuan-setup.exe",
            // 镜像前缀后不是 GitHub 地址
            "https://ghfast.top/https://evil.example.com/biejuan-setup.exe",
            // 镜像前缀后缺少内嵌地址
            "https://ghfast.top/biejuan-setup.exe",
            // 镜像前缀后使用 http
            "https://ghfast.top/http://github.com/a/b/releases/download/v1/a-setup.exe",
        ] {
            assert!(validate_update_url(url).is_err(), "{url}");
        }
    }
}
