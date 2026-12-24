"""Desktop bridge with JSON on stdin and stdout."""
import json
import sys

from .workspace import directory, request


def main():
    try:
        data = json.loads(sys.stdin.buffer.read(16*1024*1024))
        action, args = data["action"], data.get("args", {})
        if action == "trial_raise":
            from .live_trial import test_raise

            result = {"value": test_raise(directory(), args["revision"])}
        else:
            result = {"value": request(action, args)}
    except (KeyError, TypeError, IndexError, ValueError, OSError) as exc:
        result = {"error": str(exc) if isinstance(exc, ValueError) and str(exc).isidentifier() else "invalid_file"}
    print(json.dumps(result, separators=(",", ":"), allow_nan=False))


if __name__ == "__main__":
    main()
