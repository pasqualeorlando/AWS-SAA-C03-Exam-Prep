"""Upload data/questions.json to the Supabase `questions` table (insert or update by id).

Usage:
    python tools/upload_questions.py

It asks for the project URL and the SECRET key (sb_secret_... or the legacy service_role key).
You can also set SUPABASE_URL and SUPABASE_SECRET_KEY environment variables.
The secret key bypasses Row Level Security: never commit it or put it in site/.
"""
import getpass
import json
import os
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "data", "questions.json")
BATCH = 200


def main():
    url = os.environ.get("SUPABASE_URL") or input("Supabase project URL (https://xxxx.supabase.co): ").strip()
    key = os.environ.get("SUPABASE_SECRET_KEY") or getpass.getpass("Supabase secret key (input hidden): ").strip()
    url = url.rstrip("/")
    if not url.startswith("https://"):
        raise SystemExit("The project URL must start with https://")

    with open(SRC, encoding="utf-8") as f:
        questions = json.load(f)

    headers = {
        "apikey": key,
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates,return=minimal",
    }
    if not key.startswith("sb_"):  # legacy JWT keys also go in the Authorization header
        headers["Authorization"] = "Bearer " + key

    endpoint = url + "/rest/v1/questions?on_conflict=id"
    for start in range(0, len(questions), BATCH):
        batch = questions[start:start + BATCH]
        req = urllib.request.Request(endpoint, data=json.dumps(batch).encode("utf-8"),
                                     headers=headers, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                resp.read()
        except urllib.error.HTTPError as e:
            raise SystemExit(f"Upload failed at question {batch[0]['id']}: HTTP {e.code} {e.read().decode()}")
        print(f"Uploaded {start + len(batch)} / {len(questions)}")
    print("Done.")


if __name__ == "__main__":
    main()
