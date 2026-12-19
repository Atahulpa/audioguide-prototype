#!/usr/bin/env python3
"""Construit le pack de contenu « Paris » à partir de sources de la liste blanche.

Sources interrogées (et seulement elles) :
  - Wikidata (requête SPARQL + API) : lieux, coordonnées, images, identifiants Mérimée
  - Wikipédia (API, plusieurs langues) : textes d'introduction
  - Wikimedia Commons : images de référence (domaine public / licences libres)
  - Base POP / Mérimée (ministère de la Culture) : lien de la notice officielle

Sortie : app/packs/paris/pack.json + app/packs/paris/img/*.jpg

Usage : python3 scripts/build_pack.py
"""
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "packs", "paris")
IMG = os.path.join(OUT, "img")

UA = "AudioguidePrototype/0.1 (prototype; python-urllib)"

# Liste blanche : toute URL de source doit appartenir à l'un de ces domaines.
WHITELIST = {
    "wikidata.org", "wikipedia.org", "wikimedia.org", "commons.wikimedia.org",
    "pop.culture.gouv.fr", "culture.gouv.fr", "parismuseescollections.paris.fr",
    "europeana.eu", "louvre.fr", "hal.science", "persee.fr", "openedition.org",
}

# Langues récupérées directement depuis Wikipédia (texte sourcé, sans IA).
LANGS = ["fr", "en", "es", "de", "it", "pt", "ja", "zh", "ko", "ar", "ru"]

CENTER = (48.8546, 2.3500)  # entre l'île de la Cité et le Marais
RADIUS_KM = 1.3
N_SITES = 30
N_ART = 10


def allowed(url):
    host = urllib.parse.urlparse(url).hostname or ""
    return any(host == d or host.endswith("." + d) for d in WHITELIST)


def get(url, params=None, binary=False):
    if params:
        url = url + "?" + urllib.parse.urlencode(params)
    if not allowed(url):
        raise ValueError(f"Source hors liste blanche refusée : {url}")
    for attempt in range(6):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=60) as r:
                data = r.read()
            return data if binary else json.loads(data)
        except Exception as e:  # réessai (limites de débit : on respecte Retry-After)
            if attempt == 5:
                raise
            wait = 3 + attempt * 5
            ra = getattr(e, "headers", None) and e.headers.get("Retry-After")
            if ra and ra.isdigit():
                wait = max(wait, int(ra))
            time.sleep(min(wait, 60))


def sparql(q):
    res = get("https://query.wikidata.org/sparql", {"query": q, "format": "json"})
    return res["results"]["bindings"]


def qid(uri):
    return uri.rsplit("/", 1)[-1]


SITES_Q = f"""
SELECT ?item ?coord ?image ?merimee ?links WHERE {{
  SERVICE wikibase:around {{
    ?item wdt:P625 ?coord .
    bd:serviceParam wikibase:center "Point({CENTER[1]} {CENTER[0]})"^^geo:wktLiteral .
    bd:serviceParam wikibase:radius "{RADIUS_KM}" .
  }}
  ?item wdt:P1435 ?heritage ; wdt:P18 ?image ; wikibase:sitelinks ?links .
  ?fr schema:about ?item ; schema:isPartOf <https://fr.wikipedia.org/> .
  OPTIONAL {{ ?item wdt:P380 ?merimee . }}
}}
ORDER BY DESC(?links)
LIMIT 120
"""

ART_Q = """
SELECT ?item (SAMPLE(?img) AS ?image) (MAX(?l) AS ?links) WHERE {
  VALUES ?coll { wd:Q19675 wd:Q3044768 }
  ?item wdt:P31 wd:Q3305213 ; wdt:P195 ?coll ; wdt:P18 ?img ;
        wikibase:sitelinks ?l .
  ?fr schema:about ?item ; schema:isPartOf <https://fr.wikipedia.org/> .
}
GROUP BY ?item
ORDER BY DESC(?links)
LIMIT 40
"""


def entities(ids):
    out = {}
    for i in range(0, len(ids), 50):
        res = get("https://www.wikidata.org/w/api.php", {
            "action": "wbgetentities", "ids": "|".join(ids[i:i + 50]),
            "props": "labels|sitelinks|claims", "format": "json",
        })
        out.update(res["entities"])
    return out


def extracts(lang, titles):
    """Introductions en texte brut, par lots de 20 titres."""
    out = {}
    for i in range(0, len(titles), 20):
        chunk = titles[i:i + 20]
        res = get(f"https://{lang}.wikipedia.org/w/api.php", {
            "action": "query", "prop": "extracts", "exintro": 1, "explaintext": 1,
            "exlimit": 20, "redirects": 1, "titles": "|".join(chunk), "format": "json",
        })
        q = res.get("query", {})
        back = {}
        for n in q.get("normalized", []) + q.get("redirects", []):
            back[n["to"]] = back.get(n["from"], n["from"])
        for p in q.get("pages", {}).values():
            t = p.get("title")
            txt = (p.get("extract") or "").strip()
            if txt:
                out[back.get(t, t)] = clean(txt)
        time.sleep(0.3)
    return out


def clean(txt):
    txt = re.sub(r"\s*\([^()]*\)", "", txt) if len(txt) > 1500 else txt
    txt = re.sub(r"\n{2,}", "\n", txt)
    return txt[:2400]


def year_of(claims, prop):
    for c in claims.get(prop, []):
        v = c.get("mainsnak", {}).get("datavalue", {}).get("value", {})
        t = v.get("time") if isinstance(v, dict) else None
        if t:
            return int(t[1:5]) * (-1 if t.startswith("-") else 1)
    return None


def label(ent, langs=("fr", "en")):
    for l in langs:
        if l in ent.get("labels", {}):
            return ent["labels"][l]["value"]
    return ent.get("id")


def download_image(filename, dest):
    if os.path.exists(dest):
        return
    url = "https://commons.wikimedia.org/wiki/Special:FilePath/" + urllib.parse.quote(filename) + "?width=480"
    data = get(url, binary=True)
    with open(dest, "wb") as f:
        f.write(data)
    time.sleep(1.5)


def build_items(rows, kind, limit, entmap):
    items = []
    seen = set()
    for r in rows:
        q = qid(r["item"]["value"])
        if q in seen or q not in entmap:
            continue
        seen.add(q)
        ent = entmap[q]
        links = ent.get("sitelinks", {})
        titles = {l: links[l + "wiki"]["title"] for l in LANGS if l + "wiki" in links}
        if "fr" not in titles:
            continue
        item = {
            "id": q.lower(),
            "qid": q,
            "kind": kind,
            "names": {l: ent["labels"][l]["value"] for l in LANGS if l in ent.get("labels", {})},
            "titles": titles,
            "image_file": urllib.parse.unquote(r["image"]["value"].rsplit("/", 1)[-1]),
        }
        if kind == "site":
            m = re.match(r"Point\(([-\d.]+) ([-\d.]+)\)", r["coord"]["value"])
            item["lat"], item["lon"] = float(m.group(2)), float(m.group(1))
            if "merimee" in r:
                item["merimee"] = r["merimee"]["value"]
        claims = ent.get("claims", {})
        item["year"] = year_of(claims, "P571")  # date de création / fondation
        creators = [c["mainsnak"]["datavalue"]["value"]["id"] for c in claims.get("P170", []) if "datavalue" in c["mainsnak"]]
        item["creator_qids"] = creators[:2]
        items.append(item)
        if len(items) >= limit:
            break
    return items


def main():
    os.makedirs(IMG, exist_ok=True)
    print("1/5 Wikidata : monuments autour de l'île de la Cité et du Marais…")
    site_rows = sparql(SITES_Q)
    print(f"    {len(site_rows)} résultats bruts")
    print("2/5 Wikidata : tableaux du Louvre les plus documentés…")
    art_rows = sparql(ART_Q)

    ids = list({qid(r["item"]["value"]) for r in site_rows + art_rows})
    entmap = entities(ids)
    sites = build_items(site_rows, "site", N_SITES, entmap)
    arts = build_items(art_rows, "artwork", N_ART, entmap)
    items = sites + arts

    creator_ids = list({c for it in items for c in it["creator_qids"]})
    creators = entities(creator_ids) if creator_ids else {}

    print(f"3/5 Wikipédia : introductions en {len(LANGS)} langues pour {len(items)} fiches…")
    for lang in LANGS:
        titles = [it["titles"][lang] for it in items if lang in it["titles"]]
        ex = extracts(lang, titles)
        for it in items:
            t = it["titles"].get(lang)
            if t and t in ex:
                it.setdefault("texts", {})[lang] = ex[t]
        print(f"    {lang}: {sum(1 for it in items if lang in it.get('texts', {}))} textes")

    print("4/5 Commons : images de référence…")
    for it in items:
        dest = os.path.join(IMG, it["id"] + ".jpg")
        try:
            download_image(it["image_file"], dest)
            it["image"] = f"img/{it['id']}.jpg"
        except Exception as e:
            print(f"    image manquante pour {it['id']}: {e}")

    print("5/5 Sources et écriture du pack…")
    final = []
    for it in items:
        if "fr" not in it.get("texts", {}) or "image" not in it:
            continue
        src = [{"label": "Wikidata", "url": f"https://www.wikidata.org/wiki/{it['qid']}"}]
        for l, t in it["titles"].items():
            if l in it.get("texts", {}):
                src.append({"label": f"Wikipédia ({l})", "url": f"https://{l}.wikipedia.org/wiki/" + urllib.parse.quote(t.replace(' ', '_'))})
        if it.get("merimee"):
            src.append({"label": "Base Mérimée", "url": f"https://pop.culture.gouv.fr/notice/merimee/{it['merimee']}"})
        src.append({"label": "Image Wikimedia Commons", "url": "https://commons.wikimedia.org/wiki/File:" + urllib.parse.quote(it["image_file"].replace(' ', '_'))})
        bad = [s["url"] for s in src if not allowed(s["url"])]
        if bad:
            raise SystemExit(f"Source hors liste blanche : {bad}")
        it["sources"] = src
        it["creators"] = [label(creators[c]) for c in it.pop("creator_qids") if c in creators]
        it.pop("titles", None)
        final.append(it)

    pack = {
        "id": "paris",
        "name": "Paris — île de la Cité, Marais et Louvre",
        "built": time.strftime("%Y-%m-%d"),
        "center": {"lat": CENTER[0], "lon": CENTER[1]},
        "languages": LANGS,
        "whitelist": sorted(WHITELIST),
        "items": final,
    }
    with open(os.path.join(OUT, "pack.json"), "w", encoding="utf-8") as f:
        json.dump(pack, f, ensure_ascii=False, indent=1)
    n_sites = sum(1 for i in final if i["kind"] == "site")
    print(f"Pack écrit : {n_sites} lieux, {len(final) - n_sites} œuvres → {os.path.relpath(OUT, ROOT)}/pack.json")


if __name__ == "__main__":
    sys.exit(main())
