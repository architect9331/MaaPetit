//! Launch only an action already registered locally or declared by the project.
use super::options::items;
use maapetit_config::AppConfigState;
use maapetit_maa::MaaState;
use serde_json::json;

/// Action configuration is read exclusively from the original host snapshot.
pub async fn action(
    project: &AppConfigState,
    maa: &MaaState,
    id: &str,
    run: &str,
    key: &str,
) -> Result<i32, String> {
    let snapshot = project.snapshot();
    let saved = items(&snapshot.value["instances"])
        .iter()
        .find(|v| v["id"] == id)
        .ok_or("未知实例")?;
    let action = items(&saved["preActions"])
        .iter()
        .find(|v| v["id"] == key && v["enabled"] == true)
        .ok_or("前置程序未登记或未启用")?;
    let program = action["program"]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .ok_or("缺少前置程序")?;
    if action["skipIfRunning"] == true && maapetit_platform::check_process_running(program) {
        return Ok(0);
    }
    maapetit_core::run_action(
        maa.preparation_signal(id, run)?,
        id.into(),
        program.into(),
        maapetit_config::action_arguments(
            project
                .interface()
                .and_then(|pi| pi["name"].as_str())
                .unwrap_or_default(),
            action["args"].as_str().unwrap_or_default(),
        )?,
        Some(project.base().to_string_lossy().into_owned()),
        action["waitForExit"].as_bool().unwrap_or(true),
        action["useCmd"].as_bool(),
    )
    .await
}

/// Build official launcher arguments without accepting program paths or command lines from HTTP.
pub async fn start_game(
    project: &AppConfigState,
    maa: &MaaState,
    id: &str,
    run: &str,
    timeout: u16,
) -> Result<i32, String> {
    if !(30..=900).contains(&timeout) {
        return Err("启动等待时间超出范围".into());
    }
    let pi = project.interface().ok_or("项目未加载")?;
    let launch = items(&pi["pretask"])
        .iter()
        .find(|def| def["name"] == "start_game")
        .ok_or("项目未声明启动任务")?;
    let snapshot = project.snapshot();
    let instance = items(&snapshot.value["instances"])
        .iter()
        .find(|v| v["id"] == id);
    let path = instance
        .and_then(|v| {
            items(&v["tasks"])
                .iter()
                .find(|task| task["taskName"] == "__MXU_PRETASK__start_game")
        })
        .and_then(|t| t["optionValues"]["StartGameProgram"]["values"]["path"].as_str())
        .unwrap_or_default();
    let mut args = items(&launch["args"])
        .iter()
        .map(|v| v.as_str().map(str::to_owned).ok_or("无效启动参数"))
        .collect::<Result<Vec<_>, _>>()?;
    args.push(json!({"StartGameProgram":{"path":path},"StartGameTimeout":{"seconds":timeout.to_string()}}).to_string());
    maapetit_core::run_pretask(
        maa.preparation_signal(id, run)?,
        id.into(),
        launch["exec"].as_str().ok_or("无效启动程序")?.into(),
        args,
        Some(project.base().to_string_lossy().into_owned()),
        launch["cancel_on_stop"].as_bool(),
    )
    .await
}
