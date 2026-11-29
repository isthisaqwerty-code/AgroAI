"""Bounded CPU sessions and verified, atomic model downloads."""
import gc
import hashlib
import tempfile
from pathlib import Path
from threading import RLock

import httpx
import onnxruntime as ort

ROOT = Path(__file__).resolve().parent
MODEL_LOCK = RLock()
_active_name = None
_active_session = None


def digest(path):
    result = hashlib.sha256()
    with path.open("rb") as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            result.update(block)
    return result.hexdigest()


def download(url, filename, expected_hash, expected_size):
    path = ROOT / "models" / filename
    if path.exists() and path.stat().st_size == expected_size and digest(path) == expected_hash:
        return path
    path.parent.mkdir(exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as target:
            temporary = Path(target.name)
            size = 0
            with httpx.stream("GET", url, follow_redirects=True, timeout=60) as response:
                response.raise_for_status()
                for block in response.iter_bytes(1024 * 1024):
                    size += len(block)
                    if size > expected_size:
                        raise RuntimeError("Unexpected artifact length")
                    target.write(block)
        if size != expected_size or digest(temporary) != expected_hash:
            raise RuntimeError("Artifact checksum mismatch")
        temporary.replace(path)
        return path
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def detector_path():
    path = ROOT / "models" / "tomato-yolov8.onnx"
    expected = "de878af5cdb46c6c0255207281c64d85307af910f83f4256d9379f1f198fee79"
    if path.exists() and path.stat().st_size == 44741430 and digest(path) == expected:
        return path
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as output:
            temporary = Path(output.name)
            # Four pieces keep the artifact within the repository API's transport limit.
            for index in range(4):
                with path.with_name(path.name + f".part{index}").open("rb") as source:
                    for block in iter(lambda: source.read(1024 * 1024), b""):
                        output.write(block)
        if temporary.stat().st_size != 44741430 or digest(temporary) != expected:
            raise RuntimeError("Detector artifact checksum mismatch")
        temporary.replace(path)
        return path
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def session(name, path):
    # Call under MODEL_LOCK and keep the lock until inference completes.
    global _active_name, _active_session
    if _active_name != name:
        _active_session = None
        _active_name = None
        gc.collect()
        options = ort.SessionOptions()
        options.intra_op_num_threads = 1
        options.inter_op_num_threads = 1
        options.enable_cpu_mem_arena = False
        options.enable_mem_pattern = False
        ort.disable_telemetry_events()
        _active_session = ort.InferenceSession(str(path), options, providers=["CPUExecutionProvider"])
        _active_name = name
    return _active_session
