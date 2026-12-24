"""Pytest root configuration adding project root to sys.path."""
import os
import sys

project_root = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if project_root not in sys.path:
    sys.path.insert(0, project_root)

os.environ["EDGE_CACHE_DIR"] = ""  # a developer .env must not feed cached audio to tests
