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


SAMPLE = """Maya Chen
Software Engineer · React, TypeScript, Python, PostgreSQL, AWS
maya.chen@example.com | (555) 010-0144 | New York, NY | github.com/mayachen-sample

EDUCATION
University of Michigan, Ann Arbor. B.S. in Computer Science, minor in Statistics. Aug 2022 - May 2026. GPA 3.7/4.0

EXPERIENCE
Software Engineering Intern, Ledgerline (payments platform for 9,000 small businesses), New York, NY. May 2025 - Aug 2025
- Built a payment-disputes dashboard in React and TypeScript that cut a support agent's review from 6 minutes to 50 seconds

Research Assistant, Michigan HCI Lab, Ann Arbor, MI. Jan 2025 - Apr 2025
- Cleaned and analyzed 40,000 survey responses in Python (pandas) and SQL; findings went into a CHI late-breaking paper
"""


def test_places_stay_as_written_and_numbers_keep_their_commas():
    """The trailer's sample resume (2026-12-11): "Ann Arbor, MI" came back as "Detroit" (the metro it's in), the
    company was cut at the comma in "9,000", and the campus became part of the degree."""
    r = resumeai.rule_read(SAMPLE)
    assert r["basics"]["location"] == "New York, NY"
    (ledger, lab), (edu,) = r["experience"], r["education"]
    assert (ledger["company"], ledger["role"], ledger["location"]) == (
        "Ledgerline (payments platform for 9,000 small businesses)", "Software Engineering Intern", "New York, NY")
    assert (lab["company"], lab["location"]) == ("Michigan HCI Lab", "Ann Arbor, MI")
    assert (edu["school"], edu["degree"], edu["score"]) == (
        "University of Michigan, Ann Arbor", "B.S. in Computer Science, minor in Statistics", "GPA 3.7/4.0")


def test_a_company_and_its_place_are_told_apart():
    cases = {"Ramp New York, NY  Jun 2024 - Aug 2024\nSoftware Engineer Intern": ("Ramp", "New York, NY"),
             "Acme Corp, Seattle, Washington   2023 - 2024\nData Analyst": ("Acme Corp", "Seattle, Washington"),
             "Google | Software Engineer Intern | Mountain View, CA   May 2025 - Aug 2025": ("Google", "Mountain View, CA")}
    for head, want in cases.items():
        r = resumeai.rule_read(f"Jane Doe\njane@x.com\n\nEXPERIENCE\n{head}\n- Built a service used by every team in the company each day")
        (e,) = r["experience"]
        assert (e["company"], e["location"]) == want, (head, e)


def test_a_degree_under_a_year_is_not_a_number_with_a_unit():
    """"May 2026" above "M.S. in Computer Science" read as 2026m, and every such resume was flagged for it."""
    n = resumeai._numbers
    assert n("Aug 2024 – May 2026\nM.S. in Computer Science") == {"2024", "2026"}
    assert n("2026 M.S.") == {"2026"} and n("2026 M.Eng") == {"2026"}
    assert n("12M rows") == n("12 million rows")
    assert n("$2.1M, 40k users, 12 million rows, 99.9%, 150+, 3x, 5 m") == {"2.1m", "40k", "12m", "99.9%", "150+", "3x", "5m"}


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
