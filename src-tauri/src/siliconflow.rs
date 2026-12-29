#[tauri::command]
pub async fn read_siliconflow_pricing(route: &str) -> Result<String, String> {
    let url = match route {
        "xing4" => "https://www.siliconflow.cn/models/XingChenAGI%2FXing4.0-29B",
        "glm-z1" => "https://www.siliconflow.cn/models/THUDM%2FGLM-Z1-9B-0414",
        _ => return Err("不支持核价的模型".to_string()),
    };
    let request_error = || "无法读取硅基流动官网价格".to_string();
    let response = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| request_error())?
        .get(url)
        .send()
        .await
        .map_err(|_| request_error())?;
    if !response.status().is_success() {
        return Err(request_error());
    }
    response.text().await.map_err(|_| request_error())
}
