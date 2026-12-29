use std::fs;
use std::path::{Path, PathBuf};
#[cfg(not(target_os = "android"))]
use std::process::Command;
use tauri::Manager as _;

use crate::{persistence, public_banks};

fn open_directory(path: &Path) -> std::io::Result<()> {
    #[cfg(target_os = "android")]
    {
        let _ = path;
        return Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "Android 不支持打开应用资源目录",
        ));
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("explorer.exe").arg(path).spawn()?;
    }

    #[cfg(target_os = "macos")]
    {
        Command::new("open").arg(path).spawn()?;
    }

    #[cfg(all(unix, not(any(target_os = "macos", target_os = "android"))))]
    {
        Command::new("xdg-open").arg(path).spawn()?;
    }

    Ok(())
}

/// Open the writable question-bank or image-library directory.
/// Release builds use per-user app data; development uses the repository public tree.
#[tauri::command]
pub fn open_content_location(app: tauri::AppHandle, location: &str) -> Result<String, String> {
    let directory_name = content_directory_name(location)?;
    let target = writable_content_root(&app)?.join(directory_name);
    fs::create_dir_all(&target).map_err(|error| format!("无法创建资源目录：{error}"))?;
    open_directory(&target).map_err(|error| format!("无法打开资源目录：{error}"))?;
    Ok(target.to_string_lossy().into_owned())
}

pub(crate) fn development_content_root() -> Option<PathBuf> {
    #[cfg(debug_assertions)]
    {
        Some(
            PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                .join("..")
                .join("public"),
        )
    }
    #[cfg(not(debug_assertions))]
    {
        None
    }
}

pub(crate) fn user_content_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    app.path()
        .app_local_data_dir()
        .map(|directory| directory.join("content"))
        .map_err(|error| format!("无法获取应用数据目录：{error}"))
}

pub(crate) fn writable_content_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Some(root) = development_content_root() {
        Ok(root)
    } else {
        user_content_root(app)
    }
}

fn content_directory_name(location: &str) -> Result<&str, String> {
    match location {
        "subjects" => Ok("subjects"),
        "images" => Ok("images"),
        _ => Err("不支持的资源位置".to_string()),
    }
}

#[derive(serde::Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct QuestionBankEntry {
    name: String,
    file: String,
    deletable: bool,
}

#[tauri::command]
pub fn save_question_bank(
    app: tauri::AppHandle,
    payload: public_banks::BankPayload,
) -> Result<public_banks::BankSaveResult, String> {
    let _guard = persistence::DATA_LOCK.lock().map_err(|e| e.to_string())?;
    let root = writable_content_root(&app)?;
    let prefix = if cfg!(debug_assertions) {
        "/subjects"
    } else {
        "/user-subjects"
    };
    public_banks::save_bank(&root, prefix, payload)
}

#[tauri::command]
pub fn list_question_banks(app: tauri::AppHandle) -> Result<Vec<QuestionBankEntry>, String> {
    let development = development_content_root().map(|root| root.join("subjects"));
    list_question_banks_from_directories(
        development.as_deref(),
        &user_content_root(&app)?.join("subjects"),
    )
}

fn list_question_banks_from_directories(
    development: Option<&Path>,
    user: &Path,
) -> Result<Vec<QuestionBankEntry>, String> {
    let mut banks = scan_question_banks(user, "/user-subjects", true)?;
    if let Some(directory) = development {
        banks.extend(scan_question_banks(directory, "/subjects", true)?);
    }
    banks.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(banks)
}

fn scan_question_banks(
    target: &Path,
    prefix: &str,
    deletable: bool,
) -> Result<Vec<QuestionBankEntry>, String> {
    if !target.exists() {
        return Ok(Vec::new());
    }

    let entries = fs::read_dir(&target)
        .map_err(|error| format!("无法读取题库目录 {}: {error}", target.display()))?;
    let mut banks = Vec::new();

    for entry in entries {
        let entry = entry.map_err(|error| format!("无法读取题库文件: {error}"))?;
        let path = entry.path();
        if !path.is_file() {
            continue;
        }

        let Some(extension) = path.extension().and_then(|value| value.to_str()) else {
            continue;
        };
        if !extension.eq_ignore_ascii_case("json") {
            continue;
        }

        let Some(file_name) = path.file_name().and_then(|value| value.to_str()) else {
            continue;
        };
        if file_name.eq_ignore_ascii_case("banks.json") {
            continue;
        }

        let name = path
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or(file_name)
            .to_owned();
        banks.push(QuestionBankEntry {
            name,
            file: format!("{prefix}/{file_name}"),
            deletable,
        });
    }

    banks.sort_by(|left, right| left.name.cmp(&right.name));
    Ok(banks)
}

#[tauri::command]
pub fn read_question_bank(app: tauri::AppHandle, file: &str) -> Result<String, String> {
    let development = development_content_root().map(|root| root.join("subjects"));
    read_question_bank_from_directories(
        file,
        development.as_deref(),
        &user_content_root(&app)?.join("subjects"),
    )
}

fn read_question_bank_from_directories(
    file: &str,
    development: Option<&Path>,
    user: &Path,
) -> Result<String, String> {
    let (directory, file_name) = question_bank_directory(file, development, user)?;
    let target = resolve_question_bank_file(directory, file_name)?;
    let content = fs::read_to_string(&target)
        .map(|text| text.trim_start_matches('\u{feff}').to_owned())
        .map_err(|error| format!("无法读取题库，请使用 UTF-8 编码保存：{error}"))?;
    public_banks::inline_bank_images(
        content,
        directory.parent().ok_or("无法获取题库资源目录")?,
        &target,
    )
}

fn resolve_question_bank_file(directory: &Path, file_name: &str) -> Result<PathBuf, String> {
    if file_name.is_empty()
        || file_name.contains(['/', '\\', ':'])
        || file_name.eq_ignore_ascii_case("banks.json")
        || !Path::new(file_name)
            .extension()
            .is_some_and(|extension| extension.eq_ignore_ascii_case("json"))
    {
        return Err("不支持的题库文件名".to_string());
    }
    let directory = directory
        .canonicalize()
        .map_err(|error| format!("无法读取题库目录：{error}"))?;
    let target = directory
        .join(file_name)
        .canonicalize()
        .map_err(|error| format!("无法找到题库文件：{error}"))?;
    if target.parent() != Some(directory.as_path()) || !target.is_file() {
        return Err("题库文件必须位于选定的 subjects 目录内".to_string());
    }
    Ok(target)
}

#[tauri::command]
pub fn delete_question_bank(app: tauri::AppHandle, file: &str) -> Result<(), String> {
    let _guard = persistence::DATA_LOCK.lock().map_err(|e| e.to_string())?;
    let development = development_content_root().map(|root| root.join("subjects"));
    delete_question_bank_from_directories(
        file,
        development.as_deref(),
        &user_content_root(&app)?.join("subjects"),
    )
}

fn delete_question_bank_from_directories(
    file: &str,
    development: Option<&Path>,
    user: &Path,
) -> Result<(), String> {
    let (directory, file_name) = question_bank_directory(file, development, user)?;
    let target = resolve_question_bank_file(directory, file_name)?;
    // Delete only this JSON. Manually imported banks may share image resources.
    fs::remove_file(&target).map_err(|error| format!("无法删除题库 {}：{error}", target.display()))
}

fn question_bank_directory<'a>(
    file: &'a str,
    development: Option<&'a Path>,
    user: &'a Path,
) -> Result<(&'a Path, &'a str), String> {
    if let Some(name) = file.strip_prefix("/user-subjects/") {
        Ok((user, name))
    } else if let Some(name) = file.strip_prefix("/subjects/") {
        development
            .map(|directory| (directory, name))
            .ok_or_else(|| "正式版仅支持用户数据目录中的题库".to_string())
    } else {
        Err("不支持的题库路径".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TestDirectory(PathBuf);

    impl TestDirectory {
        fn new() -> Self {
            let id = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos();
            let root =
                std::env::temp_dir().join(format!("exam-content-{}-{id}", std::process::id()));
            fs::create_dir_all(&root).unwrap();
            Self(root)
        }
    }

    impl Drop for TestDirectory {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn payload(content: &str, image: &str) -> public_banks::BankPayload {
        serde_json::from_value(serde_json::json!({
            "name": "same-name",
            "directory": "import-test",
            "content": serde_json::json!([{
                "type": "single",
                "content": content,
                "image": "/images/import-test/picture.png"
            }]).to_string(),
            "images": [{ "fileName": "picture.png", "data": image }]
        }))
        .unwrap()
    }

    #[test]
    fn development_and_user_banks_are_listed_and_read_with_their_own_images() {
        let temp = TestDirectory::new();
        let bundled = temp.0.join("development-public");
        let user = temp.0.join("user-data/content");
        let original =
            public_banks::save_bank(&bundled, "/subjects", payload("bundled", "AQ==")).unwrap();
        let generated =
            public_banks::save_bank(&user, "/user-subjects", payload("user", "Ag==")).unwrap();
        assert_eq!(generated.file, "/user-subjects/same-name.json");
        assert!(Path::new(&generated.location).starts_with(user.canonicalize().unwrap()));
        let installed_before = fs::read(&original.location).unwrap();
        // A second save must not overwrite either a development bank or an existing user bank.
        let second =
            public_banks::save_bank(&user, "/user-subjects", payload("second", "Aw==")).unwrap();
        assert_ne!(second.file, generated.file);
        assert_eq!(fs::read(&original.location).unwrap(), installed_before);

        let bundled = bundled.join("subjects");
        let user = user.join("subjects");
        let banks = list_question_banks_from_directories(Some(&bundled), &user).unwrap();
        assert_eq!(banks.len(), 3);
        assert!(banks.iter().any(|entry| entry.file == original.file));
        assert!(banks.iter().any(|entry| entry.file == generated.file));
        let installed =
            read_question_bank_from_directories(&original.file, Some(&bundled), &user).unwrap();
        let saved =
            read_question_bank_from_directories(&generated.file, Some(&bundled), &user).unwrap();
        assert!(installed.contains("bundled"));
        assert!(installed.contains("data:image/png;base64,AQ=="));
        assert!(saved.contains("user"));
        assert!(saved.contains("data:image/png;base64,Ag=="));
    }

    #[test]
    fn absent_user_directory_does_not_hide_development_banks() {
        let temp = TestDirectory::new();
        let root = temp.0.join("public");
        public_banks::save_bank(&root, "/subjects", payload("bundled", "AQ==")).unwrap();
        let banks = list_question_banks_from_directories(
            Some(&root.join("subjects")),
            &temp.0.join("absent"),
        )
        .unwrap();
        assert_eq!(banks.len(), 1);
    }

    #[test]
    fn release_uses_only_user_banks_and_preserves_old_installation_files() {
        let temp = TestDirectory::new();
        let bundled = temp.0.join("installed-public");
        let user = temp.0.join("user-content");
        let installed =
            public_banks::save_bank(&bundled, "/subjects", payload("bundled", "AQ==")).unwrap();
        let generated =
            public_banks::save_bank(&user, "/user-subjects", payload("ai", "Ag==")).unwrap();
        let manual = user.join("subjects/manual.json");
        fs::write(&manual, r#"[{"type":"single","content":"manual"}]"#).unwrap();
        let bundled_subjects = bundled.join("subjects");
        let user_subjects = user.join("subjects");
        let banks = list_question_banks_from_directories(None, &user_subjects).unwrap();
        assert_eq!(banks.len(), 2);
        assert!(banks
            .iter()
            .all(|bank| bank.deletable && bank.file.starts_with("/user-subjects/")));
        assert!(
            read_question_bank_from_directories(&installed.file, None, &user_subjects).is_err()
        );
        assert!(
            delete_question_bank_from_directories(&installed.file, None, &user_subjects).is_err()
        );
        assert!(Path::new(&installed.location).is_file());
        delete_question_bank_from_directories("/user-subjects/manual.json", None, &user_subjects)
            .unwrap();
        delete_question_bank_from_directories(&generated.file, None, &user_subjects).unwrap();
        assert!(!manual.exists());
        assert!(!Path::new(&generated.location).exists());
        assert!(user.join("images/same-name/picture.png").is_file());
        let banks = list_question_banks_from_directories(None, &user_subjects).unwrap();
        assert!(banks.is_empty());
        assert!(bundled_subjects.join("same-name.json").is_file());
    }

    #[test]
    fn release_starts_with_no_public_or_user_directory() {
        let temp = TestDirectory::new();
        let user = temp.0.join("absent/content/subjects");
        assert!(list_question_banks_from_directories(None, &user)
            .unwrap()
            .is_empty());
        assert!(!user.exists());
        let saved = public_banks::save_bank(
            user.parent().unwrap(),
            "/user-subjects",
            payload("first import", "AQ=="),
        )
        .unwrap();
        assert_eq!(
            list_question_banks_from_directories(None, &user)
                .unwrap()
                .len(),
            1
        );
        let content = read_question_bank_from_directories(&saved.file, None, &user).unwrap();
        assert!(content.contains("first import"));
        assert!(content.contains("data:image/png;base64,AQ=="));
    }

    #[test]
    fn development_content_is_only_available_in_debug_builds() {
        assert_eq!(development_content_root().is_some(), cfg!(debug_assertions));
    }

    #[test]
    fn development_directory_json_can_be_deleted() {
        let temp = TestDirectory::new();
        let bank = public_banks::save_bank(&temp.0, "/subjects", payload("dev", "AQ==")).unwrap();
        let subjects = temp.0.join("subjects");
        let user = temp.0.join("absent");
        assert!(list_question_banks_from_directories(Some(&subjects), &user).unwrap()[0].deletable);
        delete_question_bank_from_directories(&bank.file, Some(&subjects), &user).unwrap();
        assert!(!Path::new(&bank.location).exists());
    }

    #[test]
    fn delete_rejects_traversal_reserved_files_and_non_json() {
        let temp = TestDirectory::new();
        let subjects = temp.0.join("subjects");
        fs::create_dir(&subjects).unwrap();
        fs::write(temp.0.join("secret.json"), "secret").unwrap();
        fs::write(subjects.join("banks.json"), "[]").unwrap();
        fs::write(subjects.join("config.txt"), "secret").unwrap();
        for file in [
            "/user-subjects/../secret.json",
            "/subjects/../secret.json",
            "/user-subjects/sub/bank.json",
            "/user-subjects/sub\\bank.json",
            "/user-subjects/C:secret.json",
            "/user-subjects/banks.json",
            "/user-subjects/config.txt",
            "/user-subjects/",
            "/other/bank.json",
        ] {
            assert!(
                delete_question_bank_from_directories(file, Some(&subjects), &subjects).is_err(),
                "{file}"
            );
        }
        assert!(temp.0.join("secret.json").is_file());
        assert!(subjects.join("banks.json").is_file());
        assert!(subjects.join("config.txt").is_file());
    }

    #[test]
    fn bank_read_rejects_path_traversal_and_reserved_files() {
        let temp = TestDirectory::new();
        for file in [
            "/user-subjects/../secret.json",
            "/user-subjects/sub/bank.json",
            "/user-subjects/sub\\bank.json",
            "/user-subjects/banks.json",
            "/user-subjects/key.txt",
            "/user-subjects/",
            "/other/bank.json",
            "/subjects/../secret.json",
            "/subjects/banks.json",
        ] {
            assert!(
                read_question_bank_from_directories(file, Some(&temp.0), &temp.0).is_err(),
                "{file}"
            );
        }
    }
}
