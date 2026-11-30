"""Extract questions/answers from the SAA-C03 PDF into data/questions.json.

Usage:  python tools/extract.py [path-to-pdf]
"""
import glob
import json
import os
import re
import sys

from pypdf import PdfReader

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# Kept outside site/ so the question bank is never published with the website.
OUT = os.path.join(ROOT, "data", "questions.json")
REPORT = os.path.join(ROOT, "tools", "extract_report.txt")

# Answers missing from the PDF, filled in from the question's explanation.
ANSWER_OVERRIDES = {
    682: ["A"],  # "Answer:" is blank; explanation describes Secrets Manager (option A)
}

HEADER_RE = re.compile(r"^\s*SAA-C03\s*[–-]\s*AWS Certified Solutions Architect\s*[–-]\s*Associate\s*\d*\s*$")
Q_RE = re.compile(r"^\s*Question\s+(\d+)\s*$")
A_RE = re.compile(r"^\s*Question\s+(\d+)\s*[–-]\s*Answer\s*$")
OPT_RE = re.compile(r"^\s*([A-H])\.\s+(.*)$")
ANSWER_RE = re.compile(r"^\s*Answers?\s*:\s*((?:[A-H]|\s|,|&|\band\b)+)$")


def load_lines(pdf_path):
    reader = PdfReader(pdf_path)
    lines = []
    for page in reader.pages:
        text = page.extract_text() or ""
        for line in text.splitlines():
            if HEADER_RE.match(line):
                continue
            lines.append(line.rstrip())
    return lines, len(reader.pages)


def split_blocks(lines):
    """Return dict num -> {'q': [...lines], 'a': [...lines]}."""
    blocks = {}
    current = None
    for line in lines:
        m = A_RE.match(line)
        if m:
            current = blocks.setdefault(int(m.group(1)), {"q": [], "a": []})["a"]
            continue
        m = Q_RE.match(line)
        if m:
            current = blocks.setdefault(int(m.group(1)), {"q": [], "a": []})["q"]
            continue
        if current is not None:
            current.append(line)
    return blocks


def join(lines):
    return re.sub(r"[ \t]+", " ", " ".join(l.strip() for l in lines if l.strip())).strip()


def parse_question(lines):
    stem, options, cur = [], [], None
    expected = "A"
    for line in lines:
        m = OPT_RE.match(line)
        if m and m.group(1) == expected:
            cur = [m.group(2)]
            options.append((m.group(1), cur))
            expected = chr(ord(expected) + 1)
        elif cur is not None:
            cur.append(line)
        else:
            stem.append(line)
    return join(stem), [{"key": k, "text": join(v)} for k, v in options]


def parse_answer(lines):
    answer, rest = None, []
    for i, line in enumerate(lines):
        m = ANSWER_RE.match(line)
        if m and answer is None:
            answer = sorted(set(re.findall(r"[A-H]", re.sub(r"\band\b", " ", m.group(1)))))
            continue
        rest.append(line)
    # drop leading "Explanation" label
    while rest and not rest[0].strip():
        rest.pop(0)
    if rest and rest[0].strip().lower() == "explanation":
        rest.pop(0)
    explanation = "\n".join(l.strip() for l in rest if l.strip())
    return answer, explanation


def main():
    pdf = sys.argv[1] if len(sys.argv) > 1 else glob.glob(os.path.join(ROOT, "*.pdf"))[0]
    lines, pages = load_lines(pdf)
    blocks = split_blocks(lines)

    questions, problems = [], []
    for num in sorted(blocks):
        b = blocks[num]
        stem, options = parse_question(b["q"])
        answer, explanation = parse_answer(b["a"])
        if not answer and num in ANSWER_OVERRIDES:
            answer = ANSWER_OVERRIDES[num]
        keys = {o["key"] for o in options}
        issue = []
        if not stem:
            issue.append("empty stem")
        if len(options) < 2:
            issue.append(f"only {len(options)} options")
        if not answer:
            issue.append("no answer found")
        elif not set(answer) <= keys:
            issue.append(f"answer {answer} not in options {sorted(keys)}")
        if issue:
            problems.append(f"Q{num}: " + "; ".join(issue))
            continue
        questions.append({
            "id": num,
            "question": stem,
            "options": options,
            "answer": answer,
            "explanation": explanation,
        })

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(questions, f, ensure_ascii=False, indent=1)

    nums = sorted(blocks)
    missing = sorted(set(range(1, nums[-1] + 1)) - set(nums)) if nums else []
    multi = sum(1 for q in questions if len(q["answer"]) > 1)
    with open(REPORT, "w", encoding="utf-8") as f:
        f.write(f"PDF pages: {pages}\n")
        f.write(f"Question blocks found: {len(blocks)}\n")
        f.write(f"Valid questions written: {len(questions)} (multi-answer: {multi})\n")
        f.write(f"Missing question numbers: {missing}\n")
        f.write(f"Skipped ({len(problems)}):\n")
        f.write("\n".join(problems) + "\n")
    print(open(REPORT, encoding="utf-8").read())


if __name__ == "__main__":
    main()
