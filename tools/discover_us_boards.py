"""Find US employers' public job boards (Greenhouse, Lever, Ashby) and keep the ones hiring for tech in the US.

Job search sites that cover thousands of companies read each company's own board; the hard part is knowing which
companies have one, and under which name. This tries every name in SEED (US tech employers, plus any already in
config.json) against all three boards' public APIs, which exist so companies can list their jobs on other sites.
A board stays when it has at least one open tech role someone in the US can take. Run it now and then: boards that
stop hiring drop out, new names can be added to SEED.

    python tools/discover_us_boards.py            # report what it finds
    python tools/discover_us_boards.py --write    # and save it to config.json
"""
import argparse
import json
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from scorer import keep_any, location_ok  # noqa: E402
from sources import Job  # noqa: E402

http = requests.Session()
http.headers["User-Agent"] = "Mozilla/5.0 (compatible; OfferOrbit/1.0)"

# Board names to try: US tech employers, from public companies to well-known startups. A name only has to match on
# one of the three boards; misses cost one request each.
SEED = """
airbnb stripe databricks coinbase dropbox pinterest lyft robinhood figma discord reddit instacart doordash doordashusa
gitlab hashicorp cloudflare datadog mongodb elastic twilio okta asana airtable brex ramp plaid chime affirm gusto
samsara rubrik snowflake roblox unity scaleai anthropic openai notion linear vercel retool webflow zapier netlify
supabase postman grammarly duolingo canva squarespace wayfair peloton spotify twitch tiktok bytedance block square
cashapp sofi marqeta toast carta mercury rippling deel remote lattice gong outreach salesloft hubspot zendesk intercom
freshworks attentive klaviyo braze amplitude mixpanel segment fivetran dbtlabs confluent cockroachlabs planetscale
neo4j redis grafanalabs sentry launchdarkly circleci github atlassian pagerduty newrelic dynatrace splunk sumologic
crowdstrike sentinelone zscaler paloaltonetworks wiz snyk lacework tanium arcticwolf abnormalsecurity 1password
bitwarden okta auth0 duo verkada flock anduril palantir shieldai skydio zipline joby archer relativity spacex
rocketlab astranis planet relativityspace hadrian vast waymo cruise aurora nuro zoox motional applied appliedintuition
scaleai labelbox snorkelai huggingface cohere mistral perplexity characterai inflection adept runwayml midjourney
stabilityai jasper writer glean hebbia harvey sierra decagon cresta observeai assemblyai deepgram elevenlabs
replit sourcegraph codeium cursor anysphere warp raycast tabnine poolside magic cognition factory modal baseten
together togetherai fireworksai anyscale weightsandbiases wandb pinecone weaviate chroma qdrant zilliz langchain
llamaindex vellum humanloop arize fiddler datarobot dataiku alteryx sigmacomputing hex mode thoughtspot looker
tableau domo starburst dremio clickhouse singlestore yugabyte timescale materialize airbyte census hightouch
rudderstack monte-carlo montecarlodata atlan alation collibra bigeye great-expectations prefect astronomer dagster
temporal temporaltechnologies render railway fly flyio heroku digitalocean linode vultr equinix fastly akamai
mux livekit agora daily stream getstream sendbird ably pusher algolia typesense contentful sanity strapi storyblok
shopify bigcommerce faire whatnot poshmark thredup stockx goat depop etsy ebay chewy instacart gopuff getir
uber lyft doordash grubhub postmates caviar turo getaround bird lime
nextdoor yelp tripadvisor expedia booking hopper kayak navan tripactions
zillow redfin opendoor compass offerpad homelight better rocketmortgage blend
robinhood public webull wealthfront betterment acorns stash albert dave brigit earnin
nerdwallet creditkarma experian chime varo current monzo n26 revolut wise payoneer
adyen checkout checkoutcom paypal venmo bolt fast rapyd modern-treasury moderntreasury unit synctera treasuryprime
increase column lithic highnote alloy socure persona onfido sardine unit21 hummingbird
oscar oscarhealth clover cityblock devoted ro hims hers nurx headway alma lyra springhealth talkspace cerebral
noom calm headspace whoop oura eightsleep tempo hydrow tonal strava
flatiron tempus color guardant grail insitro recursion benchling veeva modernhealth
epic athenahealth zocdoc doximity onemedical forward carbonhealth tia
coursera udemy masterclass outschool quizlet chegg brainly khanacademy codecademy
handshake ripplematch wayup symplicity
slack salesforce tableau mulesoft servicenow workday adobe autodesk intuit vmware broadcom nvidia amd intel
qualcomm arm micron westerndigital seagate netapp purestorage nutanix cohesity druva commvault veeam
oracle ibm cisco juniper arista hpe dell hp lenovo
apple google microsoft amazon meta netflix
twitter x snap snapchat linkedin
epicgames riotgames blizzard activision ea electronicarts valve bungie niantic scopely zynga playtika
ticketmaster stubhub seatgeek vivid eventbrite
docusign dropbox box boxinc egnyte smartsheet monday clickup wrike asana miro mural loom calendly
zoom ringcentral dialpad aircall vonage bandwidth
cloudkitchens doordash gopuff
lucid lucidmotors rivian tesla nio
flexport convoy project44 samsara motive keeptruckin fourkites
benchling ginkgo ginkgobioworks
mastercard visa amex americanexpress capitalone jpmorgan goldmansachs morganstanley citadel citadelsecurities
janestreet twosigma hudsonrivertrading hrt jumptrading drw imc optiver susquehanna sig akunacapital
virtu tower towerresearch radix fiverings five-rings belvedere
bloomberg factset morningstar msci spglobal
nasdaq ice cme
deshaw de-shaw point72 millennium bridgewater
""".split()


def board_jobs(kind: str, token: str) -> list[Job]:
    try:
        if kind == "greenhouse":
            r = http.get(f"https://boards-api.greenhouse.io/v1/boards/{token}/jobs", timeout=20)
            rows = r.json().get("jobs", []) if r.status_code == 200 else []
            return [Job(source="Greenhouse", id=str(j["id"]), title=j.get("title", ""), company=token,
                        location=(j.get("location") or {}).get("name", ""), url=j.get("absolute_url", "")) for j in rows]
        if kind == "lever":
            r = http.get(f"https://api.lever.co/v0/postings/{token}?mode=json", timeout=20)
            rows = r.json() if r.status_code == 200 and r.text.startswith("[") else []
            out = []
            for j in rows:
                cats = j.get("categories") or {}
                locs = list(cats.get("allLocations") or [cats.get("location", "")])
                if j.get("workplaceType") == "remote":
                    locs.append("Remote")
                out.append(Job(source="Lever", id=j["id"], title=j.get("text", ""), company=token,
                               location=", ".join(filter(None, locs)), url=j.get("hostedUrl", "")))
            return out
        if kind == "ashby":
            r = http.get(f"https://api.ashbyhq.com/posting-api/job-board/{token}", timeout=20)
            rows = r.json().get("jobs", []) if r.status_code == 200 else []
            out = []
            for j in rows:
                locs = [j.get("location", "")] + [s.get("location", "") for s in j.get("secondaryLocations", [])]
                if j.get("isRemote"):
                    locs.append("Remote")
                out.append(Job(source="Ashby", id=j.get("id", ""), title=j.get("title", ""), company=token,
                               location=" · ".join(filter(None, locs)), url=j.get("jobUrl", "")))
            return out
    except (requests.RequestException, ValueError):
        pass
    return []


def board_name(kind: str, token: str) -> str:
    """The company's display name, as its board states it."""
    try:
        if kind == "greenhouse":
            r = http.get(f"https://boards-api.greenhouse.io/v1/boards/{token}", timeout=15)
            if r.status_code == 200:
                return r.json().get("name") or ""
    except (requests.RequestException, ValueError):
        pass
    return ""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--write", action="store_true")
    ap.add_argument("--min", type=int, default=1, help="keep boards with at least this many US tech jobs")
    args = ap.parse_args()
    cfg_path = ROOT / "config.json"
    cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
    names = {}
    for key in ("greenhouse_companies", "lever_companies", "ashby_companies"):
        for e in cfg.get(key, []):
            slug, _, name = e.partition("|")
            names[slug.lower()] = name
    seeds = sorted({re.sub(r"[^a-z0-9-]", "", s.lower()) for s in SEED} | set(names))
    tasks = [(k, s) for s in seeds for k in ("greenhouse", "lever", "ashby")]
    print(f"Trying {len(seeds)} names on 3 boards ({len(tasks)} requests) ...", flush=True)

    def check(task):
        kind, token = task
        jobs = board_jobs(kind, token)
        us_tech = [j for j in jobs if keep_any(j) and location_ok(j)]
        return kind, token, len(jobs), len(us_tech)

    with ThreadPoolExecutor(max_workers=32) as ex:
        found = [r for r in ex.map(check, tasks) if r[2]]
    keep = sorted([r for r in found if r[3] >= args.min], key=lambda r: -r[3])
    print(f"{len(found)} boards answered; {len(keep)} have US tech openings ({sum(r[3] for r in keep)} jobs).")
    for kind, token, total, us in keep[:40]:
        print(f"  {kind:<10} {token:<24} {us:>4} US tech of {total}")
    if not args.write:
        return

    def label(kind, token):
        n = names.get(token) or board_name(kind, token) or token.replace("-", " ").title()
        return f"{token}|{n}"
    by_kind = {"greenhouse": [], "lever": [], "ashby": []}
    with ThreadPoolExecutor(max_workers=16) as ex:
        labels = list(ex.map(lambda r: (r[0], label(r[0], r[1])), keep))
    for kind, entry in labels:
        by_kind[kind].append(entry)
    cfg["greenhouse_companies"], cfg["lever_companies"], cfg["ashby_companies"] = (
        by_kind["greenhouse"], by_kind["lever"], by_kind["ashby"])
    cfg_path.write_text(json.dumps(cfg, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Saved: {len(by_kind['greenhouse'])} Greenhouse, {len(by_kind['lever'])} Lever, "
          f"{len(by_kind['ashby'])} Ashby boards.")


if __name__ == "__main__":
    main()
