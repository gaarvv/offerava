"""Read a resume (PDF / DOCX / TXT) and pull out the skills profile."""
from dataclasses import dataclass
from pathlib import Path

from skills import extract_skills


@dataclass
class Profile:
    text: str
    skills: set[str]


def read_text(path: str) -> str:
    p = Path(path)
    if not p.exists():
        raise FileNotFoundError(f"Resume not found: {p}")
    suffix = p.suffix.lower()
    if suffix == ".pdf":
        from pypdf import PdfReader
        return "\n".join(page.extract_text() or "" for page in PdfReader(p).pages)
    if suffix == ".docx":
        from docx import Document
        return "\n".join(par.text for par in Document(p).paragraphs)
    return p.read_text(encoding="utf-8", errors="ignore")


def load_profile(path: str) -> Profile:
    text = read_text(path)
    return Profile(text=text, skills=extract_skills(text))
