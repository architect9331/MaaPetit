"""Opt-in stack sampling for the Python children of the profiled command."""

import atexit
import os
import sys
import threading
import time


def sample(path, stopped):
    import json

    previous = {}
    with open(path, "x", encoding="utf-8") as sink:
        while not stopped.is_set():
            tick = time.perf_counter_ns() // 100
            threads = {t.ident: t.native_id for t in threading.enumerate()}
            for ident, frame in sys._current_frames().items():
                if ident == threading.get_ident():
                    continue
                stack = []
                while frame:
                    code = frame.f_code
                    stack.append(
                        f"{code.co_name} @ {os.path.basename(code.co_filename)}:{frame.f_lineno}"
                    )
                    frame = frame.f_back
                tid = threads.get(ident) or ident
                changed = previous.get(tid) != stack
                previous[tid] = stack
                sink.write(json.dumps([tick, tid, stack if changed else None]) + "\n")
            sink.flush()
            stopped.wait(0.002)


if folder := os.getenv("MAAPETIT_PROFILE_DIR"):
    done = threading.Event()
    sampler = threading.Thread(
        target=sample,
        args=(os.path.join(folder, f"{os.getpid()}.jsonl"), done),
        daemon=True,
    )
    sampler.start()
    atexit.register(sampler.join, 1)
    atexit.register(done.set)
