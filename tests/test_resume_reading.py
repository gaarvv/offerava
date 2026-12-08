"""Reading a resume file: the person's name as they spell it, and their links as the file has them.

    python tests/test_resume_reading.py      (or: python -m pytest tests)

The fixtures are a fictional person's resume printed to PDF by Chrome (tests/fixtures/resume-link-labels.html): links
behind labels ("LinkedIn", "GitHub", "Live"), a skill that looks like a domain (Socket.io). resume-spaced-caps.pdf is the
same page with the name set in spaced capitals, which plain PDF extraction splits in the wrong place.
"""
import copy
import io
import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
os.environ.setdefault("DB_PATH", os.path.join(tempfile.mkdtemp(prefix="oo-test-"), "test.db"))
os.environ.setdefault("DISABLE_SCHEDULER", "1")

import resumeai  # noqa: E402

FIX = ROOT / "tests" / "fixtures"
LINKS = "linkedin.com/in/aarav-shrivastava-07 · github.com/aaravs-dev · aarav.design"


def _read(name):
    text = resumeai.pdf_text((FIX / name).read_bytes())
    return text, resumeai.rule_read(text)


def test_links_behind_labels_are_the_files_own_addresses():
    text, doc = _read("resume-link-labels.pdf")
    b = doc["basics"]
    assert b["links"] == LINKS, b["links"]
    assert b["phone"] == "+1 (415) 555-0134" and b["email"] == "aarav.s@example.com"
    assert [(p["name"], p["link"]) for p in doc["projects"]] == [
        ("HostelHub", "github.com/aaravs-dev/hostel-hub"), ("PaperMind", "papermind-ai.vercel.app/demo")]
    assert doc["projects"][1]["stack"] == "Next.js, LangChain, Socket.io"


def test_a_name_in_spaced_capitals_is_put_back_together():
    text, doc = _read("resume-spaced-caps.pdf")
    assert text.splitlines()[0] == "AARAV SHRIVASTAVA"   # plain extraction gives "AARAV SHRI VASTAVA"
    assert doc["basics"]["name"] == "Aarav Shrivastava"
    assert doc["basics"]["links"] == LINKS


def test_the_rest_of_the_page_reads_too():
    _, doc = _read("resume-link-labels.pdf")
    (job,) = doc["experience"]
    assert (job["role"], job["company"], job["start"], job["end"]) == ("Software Engineer Intern", "Ramp", "May 2025", "Aug 2025")
    assert job["bullets"][0].endswith("cutting manual review by 40%.")  # a wrapped line, joined
    (edu,) = doc["education"]
    assert (edu["degree"], edu["score"]) == ("B.S. in Computer Science", "GPA: 3.8/4.0")


def test_a_library_is_never_a_link():
    doc = resumeai.rule_read("Dev Patel\ndev@example.com | 555 010 9999\nSkills\nNode.js, Socket.io, Next.js\n"
                             "Projects\nChat | Socket.io, Node.js\nA chat app for 40 people with rooms and read receipts and history.")
    assert doc["basics"]["links"] == "" and doc["projects"][0]["link"] == ""


def test_a_split_name_is_joined_by_the_persons_handles_and_never_split():
    fix = resumeai._fix_name
    assert fix("GAR V SHRIV ASTA V A", ["g.s", "garv-shrivastava-2403"]) == "Garv Shrivastava"
    assert fix("AARAV SHRI VASTAVA", ["aarav.s", "aarav-shrivastava-07"]) == "Aarav Shrivastava"
    assert fix("JEAN LUC PICARD", ["jean-luc-picard"]) == "Jean Luc Picard"         # the handle agrees: as written
    assert fix("Mary-Jane O'Neil", ["maryjane-oneil"]) == "Mary-Jane O'Neil"        # not in capitals: as written
    assert fix("AARAV K SHRIVASTAVA", ["aarav-shrivastava"]) == "Aarav K Shrivastava"  # never drops a letter


def test_an_ai_reading_keeps_the_files_spelling_and_links():
    text, doc = _read("resume-link-labels.pdf")
    ai = copy.deepcopy(doc)
    ai["basics"].update(name="Aarav Srivastava", links="LinkedIn · github.com/aarav-s", phone="415-555-0134")
    ai["projects"][0]["link"] = "github.com/aarav/hostelhub"
    ai["projects"][1]["link"] = ""
    resumeai._keep_file_facts(ai, doc, text)
    assert ai["basics"]["name"] == "Aarav Shrivastava" and ai["basics"]["links"] == LINKS
    assert ai["basics"]["phone"] == "+1 (415) 555-0134"
    assert [p["link"] for p in ai["projects"]] == ["github.com/aaravs-dev/hostel-hub", "papermind-ai.vercel.app/demo"]
    faithful = copy.deepcopy(doc)
    faithful["basics"]["name"] = "AARAV Shrivastava"   # the model's capitals, the file's letters: the model's
    resumeai._keep_file_facts(faithful, doc, text)
    assert faithful["basics"]["name"] == "AARAV Shrivastava"


def test_word_hyperlinks_are_read_with_their_addresses():
    from docx import Document
    from docx.opc.constants import RELATIONSHIP_TYPE as RT
    from docx.oxml.shared import OxmlElement, qn

    def link(p, url, text):
        h = OxmlElement("w:hyperlink")
        h.set(qn("r:id"), p.part.relate_to(url, RT.HYPERLINK, is_external=True))
        r, t = OxmlElement("w:r"), OxmlElement("w:t")
        t.text = text
        r.append(t)
        h.append(r)
        p._p.append(h)
    d = Document()
    d.add_paragraph("Aarav Shrivastava")
    p = d.add_paragraph("aarav.s@example.com | +1 415 555 0134 | ")
    link(p, "https://www.linkedin.com/in/aarav-shrivastava-07/", "LinkedIn")
    p.add_run(" | ")
    link(p, "https://github.com/aaravs-dev", "GitHub")
    d.add_paragraph("Projects")
    link(d.add_paragraph(""), "https://github.com/aaravs-dev/hostel-hub", "HostelHub")
    d.add_paragraph("Built a room booking app used by 600 students, with a FastAPI backend and a React front end.")
    buf = io.BytesIO()
    d.save(buf)
    doc = resumeai.rule_read(resumeai.docx_text(buf.getvalue()))
    assert doc["basics"]["links"] == "linkedin.com/in/aarav-shrivastava-07 · github.com/aaravs-dev"
    assert doc["projects"][0]["link"] == "github.com/aaravs-dev/hostel-hub"


def test_the_landing_pages_sample_resume_reads_as_before():
    import server
    b = resumeai.rule_read(server.SAMPLE_RESUME)["basics"]
    assert (b["name"], b["links"]) == ("Maya Chen", "github.com/mayachen-sample · linkedin.com/in/mayachen-sample")


if __name__ == "__main__":
    failed = 0
    for name, fn in [(k, v) for k, v in dict(globals()).items() if k.startswith("test_") and callable(v)]:
        try:
            fn()
            print(f"ok    {name}")
        except Exception as e:  # report every test, then fail the run
            failed += 1
            print(f"FAIL  {name}: {e!r}")
    sys.exit(1 if failed else 0)
