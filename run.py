"""Open the standalone offline dashboard. No controller or broker is started."""
import argparse
import json
from pathlib import Path
import webbrowser


def demo():
    folder = Path(__file__).resolve().parent
    assets = ["index.html", "app.css", "app.js", "replay.css", "replay.js", "compare.css", "compare.js",
              "lab.css", "lab.js", "shadow.css", "shadow.js", "broker.css", "broker.js",
              "feed.css", "feed.js", "operations.css", "operations.js", "us.js", "context.js", "memory.js",
              "instances-panel.html", "instances.js", "instances.css",
              "depth-panel.html", "depth.js", "depth.css",
              "rl-panel.html", "rl.js", "rl.css",
              "newsroom.html", "studio-panel.html", "research-panels.js", "research-panels.css",
              "dashboard.html", "recipes.js", "studio.css", "studio.js"]
    for asset in assets:
        if not (folder / asset).is_file():
            raise FileNotFoundError(asset)
    return {"summary": "독립 화면 파일 확인", "result": {"entry": "dashboard.html", "assets": assets}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    result = demo()
    print(json.dumps(result))
    if not args.check:
        webbrowser.open(Path(__file__).resolve().with_name("dashboard.html").as_uri())
