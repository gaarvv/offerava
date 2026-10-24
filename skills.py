"""Skill vocabulary: canonical name -> regex. Used on both the resume and job descriptions."""
import re

# Patterns are case-insensitive unless listed in CASE_SENSITIVE.
SKILLS = {
    # Languages
    "Java": r"\bjava\b(?!\s*script)",
    "JavaScript": r"\bjavascript\b|\bes6\b",
    "TypeScript": r"\btypescript\b",
    "Python": r"\bpython\b",
    "SQL": r"\bsql\b",
    "C++": r"\bc\+\+|\bcpp\b",
    "Go": r"\bgolang\b",
    "Rust": r"\brust\b",
    "Kotlin": r"\bkotlin\b",
    "C#": r"\bc#|\.net\b",
    "PHP": r"\bphp\b",
    "Ruby": r"\bruby\b|\brails\b",
    # Frontend
    "React": r"\breact(?:\.js|js)?\b(?!\s*native)",
    "React Native": r"\breact\s*native\b",
    "Next.js": r"\bnext\.?js\b",
    "Redux": r"\bredux\b",
    "Angular": r"\bangular\b",
    "Vue": r"\bvue(?:\.js|js)?\b",
    "Tailwind CSS": r"\btailwind\b",
    "HTML": r"\bhtml5?\b",
    "CSS": r"\bcss3?\b",
    # Backend
    "Node.js": r"\bnode(?:\.js|js)?\b",
    "Express.js": r"\bexpress(?:\.js|js)\b|node(?:\.js)?\s*/\s*express\b|\bexpress\s+framework",
    "NestJS": r"\bnest\.?js\b",
    "FastAPI": r"\bfast\s?api\b",
    "Django": r"\bdjango\b",
    "Flask": r"\bflask\b",
    "Spring Boot": r"\bspring\s*boot\b|\bspring\b",
    "REST APIs": r"\brest(?:ful)?\b(?:\s*api)?|\bapis?\b",
    "GraphQL": r"\bgraphql\b",
    "Microservices": r"\bmicro-?services?\b",
    "JWT / Auth": r"\bjwt\b|\boauth\b|authentication",
    "WebSockets": r"\bwebsockets?\b|socket\.io",
    "Cron / Jobs": r"\bcron\b|job\s*schedul",
    "RBAC": r"\brbac\b|role[- ]based access",
    "Payments": r"\bpayments?\b|\bescrow\b",
    # Data
    "MongoDB": r"\bmongo(?:db)?\b|\bmongoose\b",
    "PostgreSQL": r"\bpostgres(?:ql)?\b",
    "MySQL": r"\bmysql\b",
    "Redis": r"\bredis\b",
    "Kafka": r"\bkafka\b",
    "Elasticsearch": r"\belastic\s?search\b",
    # Analytics / data engineering
    "Excel": r"\bExcel\b|\bspreadsheets?\b",
    "Power BI": r"\bpower\s?bi\b",
    "Tableau": r"\btableau\b",
    "Pandas": r"\bpandas\b",
    "NumPy": r"\bnumpy\b",
    "Statistics": r"\bstatistics\b|\bstatistical\b|hypothesis testing|\ba/b test",
    "Data Visualization": r"data visuali[sz]ation|\blooker\b|\bdashboarding\b",
    "Spark": r"\bspark\b|\bpyspark\b",
    "Airflow": r"\bairflow\b",
    "Snowflake": r"\bsnowflake\b",
    "dbt": r"\bdbt\b",
    # Mobile
    "Android": r"\bandroid\b",
    "iOS / Swift": r"\bios\b|\bswift(?:ui)?\b",
    "Flutter": r"\bflutter\b|\bdart\b",
    # AI / LLM
    "LLM": r"\bllms?\b|large language model",
    "Generative AI": r"\bgen\s?ai\b|generative ai",
    "LangChain": r"\blangchain\b|\blanggraph\b",
    "RAG": r"\bRAG\b|retrieval[- ]augmented",
    "Vector DB": r"\bchroma(?:db)?\b|\bpinecone\b|\bvector\s*(?:db|database|store)s?\b|\bfaiss\b|\bweaviate\b",
    "Embeddings": r"\bembeddings?\b|hugging\s?face|sentence[- ]transformers?",
    "Prompt Engineering": r"prompt engineering|prompt design|\bprompts\b",
    "Machine Learning": r"machine learning|\bml\b",
    "Deep Learning": r"deep learning|\bpytorch\b|\btensorflow\b",
    "NLP": r"\bnlp\b|natural language processing",
    # DevOps / tools
    "Git": r"\bgit\b|\bgithub\b|\bgitlab\b",
    "Docker": r"\bdocker\b|container",
    "Kubernetes": r"\bkubernetes\b|\bk8s\b",
    "AWS": r"\baws\b|amazon web services",
    "GCP": r"\bgcp\b|google cloud",
    "Azure": r"\bazure\b",
    "CI/CD": r"\bci\s*/\s*cd\b|continuous integration|github actions|jenkins",
    "Linux": r"\blinux\b|\bunix\b",
    "Testing": r"\bunit test|integration test|\bjest\b|\bpytest\b|\btdd\b|test automation",
    "Postman": r"\bpostman\b",
    "Selenium": r"\bselenium\b",
    "Cypress / Playwright": r"\bcypress\b|\bplaywright\b",
    "Terraform": r"\bterraform\b|infrastructure as code",
    "Embedded C": r"\bembedded c\b|\brtos\b|microcontroller|\bstm32\b",
    "Vercel / Render": r"\bvercel\b|\brender\.com\b|\bnetlify\b",
    # Fundamentals
    "DSA": r"data structures|algorithms|\bdsa\b|problem[- ]solving",
    "System Design": r"system design|scalab|distributed systems",
    "OOP": r"\boops?\b|object[- ]oriented",
}

CASE_SENSITIVE = {"RAG", "Excel"}

_COMPILED = {
    name: re.compile(p, 0 if name in CASE_SENSITIVE else re.IGNORECASE)
    for name, p in SKILLS.items()
}

# Generic skills nearly every SWE posting mentions; they count less toward a match.
LOW_SIGNAL = {"REST APIs", "Git", "DSA", "System Design", "OOP", "Prompt Engineering",
              "Payments", "Cron / Jobs", "Testing", "HTML", "CSS"}


def extract_skills(text: str) -> set[str]:
    return {name for name, rx in _COMPILED.items() if rx.search(text or "")}
