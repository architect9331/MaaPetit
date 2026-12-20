from maapetit import mcp
from . import ToolError
from .task_schema import (
    visible,
    canonical_task_name,
    task_definitions,
    option_keys,
    _visible_presets,
    _redact_option_value,
    describe_option,
    page_of,
    task_of,
)


def get_setup_status(_):
    interface = mcp.load_interface()
    definitions = task_definitions(interface)
    config = mcp.load_config()
    is_running = mcp.running()
    status = {
        "version": interface["version"], "app_running": is_running, "config_exists": config is not None,
        "can_write": mcp.ALLOW_WRITE and not is_running and config is not None, "write_enabled": mcp.ALLOW_WRITE,
        "first_run_notice_confirmed": False, "pages": [],
        "requirements": ["游戏画面为 16:9 窗口模式（推荐 1920×1080 或 1280×720）、16:10 全屏或 21:9 超宽屏；画面配置会按窗口分辨率自动识别",
                         "若游戏以管理员权限运行，请同样以管理员权限启动 MaaPetit",
                         "核对「设置 → 运行与快捷键 → 游戏键位与对话辅助」符合当前操作习惯",
                         "所选任务涉及的界面或地图功能（如星空街市、足迹手册）已在游戏内解锁"],
    }
    if config:
        status["first_run_notice_confirmed"] = bool(config.get("settings", {}).get("setupVersion"))
        status["pages"] = [{"id": page.get("id"), "name": page.get("name"), "tasks": [
            {"task": canonical_task_name(task.get("taskName")), "enabled": task.get("enabled", False)}
            for task in page.get("tasks", [])
            if (defn := definitions.get(canonical_task_name(task.get("taskName")))) is None or visible(defn)
        ]} for page in config.get("instances", [])]
    return status


def list_tasks(_):
    interface = mcp.load_interface()
    definitions = task_definitions(interface)
    return [{"name": name, "label": task.get("label"), "description": task.get("description"),
             "group": task.get("group", []), "default_enabled": task.get("default_check", False),
             "options": task.get("option", [])}
            for name, task in definitions.items() if visible(task)]


def list_presets(_):
    interface = mcp.load_interface()
    definitions = task_definitions(interface)
    return [
        {
            "name": preset["name"],
            "label": preset["label"],
            "description": preset["description"],
            "tasks": [
                {
                    "task": item["task"],
                    "label": item["label"],
                    "enabled": item["enabled"],
                    "options": item["redacted_options"],
                }
                for item in preset["tasks"]
            ],
        }
        for preset in _visible_presets(interface, definitions)
    ]


def get_task_options(args):
    interface = mcp.load_interface()
    task_name = canonical_task_name(args["task"])
    task = task_definitions(interface).get(task_name)
    if not task or not visible(task):
        raise ToolError(f"没有任务 {args['task']}，可以先调用 list_tasks。")
    keys = []
    for key in task.get("option", []):
        option_keys(key, interface["options"], keys)
    result = {"options": [describe_option(key, interface["options"][key]) for key in keys]}
    page = args.get("page")
    if page:
        saved = task_of(page_of(mcp.load_config(), page), task_name).get("optionValues", {})
        result["current"] = {
            key: _redact_option_value(interface["options"][key], saved[key])
            for key in keys if key in saved
        }
    return result
