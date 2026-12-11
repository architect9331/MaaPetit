from __future__ import annotations

import os


def pytest_configure() -> None:
    # Avoid N_workers * N_cores OpenCV thread oversubscription under pytest-xdist.
    if os.environ.get("PYTEST_XDIST_WORKER"):
        try:
            import cv2

            cv2.setNumThreads(1)
        except Exception:
            pass
