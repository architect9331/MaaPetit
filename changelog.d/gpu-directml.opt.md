- Windows 下 ONNX 推理（鱼影检测/海面分割）优先使用 DirectML（GPU），实测单帧 9.8ms vs CPU 24.8ms，约 2.5x 加速。 @kyl126
- GPU 不可用（无显卡 / DLL 无 DirectML 符号 / 非 Windows）时自动回退 CPU，再回退 OpenCV DNN，行为与原版一致。 @kyl126
- 新增 `backend_device`（`dml:N` / `cpu`）与一次性启动日志，并支持 `MAAPETIT_ORT_DML=0` 强制 CPU 便于对比排查。 @kyl126

