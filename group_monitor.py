"""
Group Central Bank Monitor: Access Bank Subsidiaries
=====================================================
One config-driven monitor covering the central banks of Access Bank's
subsidiary countries. Adding a new country means adding a REGULATORS entry,
not writing a new script.

Recipients: Internal Audit (Group Office) distribution list.

Design notes
------------
Every lesson from the Nigerian monitors is baked in from the start:

  * Age filter runs on EVERY run, not only the first (the NAICOM lesson: a
    source can present old material as new, and a first-run-only filter
    gives no ongoing cover).
  * Bulk safeguard: an unusually large batch in one run is treated as a
    re-listing event and routed to review rather than to the group.
  * Deterministic pre-check before any AI call (the PenCom lesson: never let
    the AI second-guess an explicitly labelled regulatory instrument).
  * Noise filter: some central banks publish high-volume routine items
    (Bank of Ghana posts daily gold coin pricing). These are dropped by
    keyword before any AI cost is incurred.
  * Fail-safe defaults: if the AI is unreachable, items are kept, not lost.
  * Non-English sources are summarised in English; the link always points at
    the original document in its source language.

Certificate handling
--------------------
Some regulator sites serve an incomplete certificate chain, meaning they omit
an intermediate certificate that browsers fetch automatically but Python's
requests library will not. Bank of Ghana is one of these. The fix is to supply
the missing intermediate explicitly via the "ca_bundle" config key, which is
combined with certifi's trusted roots at runtime. SSL verification stays fully
enabled throughout. Verification is never disabled anywhere in this file.

Environment variables
---------------------
    ANTHROPIC_API_KEY        Claude API key
    POWER_AUTOMATE_URL       Shared Power Automate flow URL
    GROUP_RECIPIENTS         Group Internal Audit distribution list
    GROUP_REVIEW_RECIPIENTS  Reviewer address for held batches (falls back
                             to GROUP_RECIPIENTS if unset)
    TEST_MODE                "true" limits processing during testing
    REGULATOR                Which regulator to run, e.g. "ghana"

Usage
-----
    REGULATOR=ghana python group_monitor.py
"""

import os
import io
import re
import json
import base64
import html
import logging
import tempfile
import certifi
import requests
from datetime import datetime
from email.utils import parsedate_to_datetime
from urllib.parse import urlparse, urljoin, quote

try:
    from pypdf import PdfReader
except ImportError:
    from PyPDF2 import PdfReader


# ─────────────────────────────────────────────
#  REGULATOR CONFIGURATION
#  Add a new country by adding an entry here.
# ─────────────────────────────────────────────

REGULATORS = {
    "ghana": {
        "country":      "Ghana",
        "subsidiary":   "Access Bank Ghana Plc",
        "regulator":    "Bank of Ghana",
        "short_name":   "BoG",
        "base_url":     "https://www.bog.gov.gh",
        # Ordered list of sources to try. First one that yields items wins.
        "feeds": [
            "https://www.bog.gov.gh/notice/feed/",
            "https://www.bog.gov.gh/feed/",
        ],
        # Fallback if no feed responds: scrape the notices listing.
        "listing_page": "https://www.bog.gov.gh/notice/",
        "listing_link_pattern": r'href=["\'](https?://www\.bog\.gov\.gh/notice/[^"\']+)["\']',
        "language":     "English",
        "state_file":   "seen_ghana.json",
        # National flag colours, used for the strip above the email header and
        # the accent on the subsidiary ribbon. This is what marks an email as
        # cross-border at a glance, distinguishing it from the Nigerian
        # monitors, which have no strip. Every new country supplies its own.
        "flag_colors":  ["#CE1126", "#FCD116", "#006B3F"],
        # Turns on the flag strip, the cross-border ribbon, and the
        # country-first subject line. Home-country regulators omit this.
        "subsidiary_branding": True,
        # Bank of Ghana serves an INCOMPLETE certificate chain. Their server
        # omits the DigiCert intermediate that sits between their own
        # certificate and the DigiCert Global Root G2 already trusted by
        # certifi. Browsers fetch that intermediate automatically; Python does
        # not, so every request fails with SSLCertVerificationError.
        #
        # certs/bog_intermediate.pem is that missing intermediate:
        #   Subject : CN=DigiCert Global G2 TLS RSA SHA256 2020 CA1
        #   Issuer  : CN=DigiCert Global Root G2  (already in certifi)
        #   Expires : 29 March 2031
        #
        # Supplying it completes the chain with verification fully intact.
        #
        # WATCH ITEM: the Bank of Ghana leaf certificate expires 24 August
        # 2026. If they renew onto a different DigiCert intermediate, Ghana
        # will start failing again. The fail-safe design means the run aborts
        # loudly without corrupting state, so nothing is lost. If that
        # happens, re-run the diagnostic and replace this file.
        "ca_bundle": os.path.join("certs", "bog_intermediate.pem"),
        # HARD EXCLUSIONS, applied before the instrument check.
        #
        # Bank of Ghana titles its procurement adverts "Notice", exactly as it
        # titles genuine directives, so the instrument check keeps them and the
        # noise list never gets a chance to run. Two arrived in four weeks:
        # banknote banding machines, then letterhead paper.
        #
        # Every phrase below is procurement vocabulary that could not appear in
        # the title of an instrument imposing obligations on a bank. Nothing
        # broader belongs here. In particular never add "supply" alone, which
        # would catch "supply of credit" and similar, nor "tender", which
        # appears in "tender of legal currency".
        #
        # Scam alerts are deliberately NOT excluded. They impose no obligation
        # on Access Bank Ghana, but they carry read-across value for fraud and
        # financial crime teams.
        #
        # Every exclusion is logged by title, so a wrong drop is visible in the
        # run log rather than disappearing silently.
        "hard_exclude_keywords": [
            "competitive tendering",
            "invitation to bid", "invitation for bid",
            "expression of interest",
            "request for proposal", "request for quotation",
            "procurement and supply", "procurement of",
            "prequalification", "pre-qualification",
            # Addenda to tenders, e.g. "Notice No.37 - Addendum No. 01 to
            # Tender Documents" (UPS batteries, October 2026). Safe: does not
            # match "tender of legal currency".
            "tender document",
        ],
        # Routine, high-volume publications that are NOT regulatory circulars.
        # Bank of Ghana posts gold coin pricing almost daily.
        # IMPORTANT: keep these phrases specific. A bare word like "pricing"
        # would also match "Prohibition of Pricing ... in Foreign Currency",
        # which is a genuine directive. Noise keywords must never be broad
        # enough to swallow a real instrument.
        "noise_keywords": [
            "gold coin", "gold-coin",
            "treasury bill", "t-bill auction", "bills results",
            "auction result", "auction results",
            "exchange rate", "interbank rate", "daily interbank",
            "weekly bulletin", "daily rate",
        ],
        # If the title contains any of these, it is ALWAYS relevant. No AI call.
        "instrument_keywords": [
            "notice", "directive", "guideline", "circular", "regulation",
            "framework", "licence", "license", "revocation", "prohibition",
            "capital requirement", "aml", "cft", "supervis",
        ],
    },
    "kenya": {
        "country":      "Kenya",
        # CONFIRM THE LEGAL ENTITY NAME with Group Office before go-live. The
        # National Bank of Kenya acquisition may have changed the registered
        # name of the subsidiary.
        "subsidiary":   "Access Bank Kenya Plc",
        "regulator":    "Central Bank of Kenya",
        "short_name":   "CBK Kenya",
        "base_url":     "https://www.centralbank.go.ke",
        # No usable feed. The site-wide RSS at /feed/ carries surveys, MPC
        # briefings and job adverts, and no circulars at all. The /news/feed/
        # and /press/feed/ endpoints return valid but empty feeds. So the
        # listing page is the only source.
        "feeds": [],
        "listing_page": "https://www.centralbank.go.ke/policy-procedures/legislation-and-guidelines/circulars/",
        # Anchor mode: circulars link straight to PDFs under
        # /uploads/banking_circulars/ and the real title is in the link text.
        # The path prefix matters. The same page also carries six sidebar PDF
        # links under /wp-content/uploads/ that appear on every CBK page, and
        # this pattern excludes them.
        "listing_anchor_pattern":
            r'<a\b[^>]*href=["\'](/uploads/banking_circulars/[^"\']+)["\'][^>]*>(.*?)</a>',
        "language":     "English",
        "state_file":   "seen_kenya.json",
        # Kenya flag: black, red, green.
        "flag_colors":  ["#000000", "#BB0000", "#006600"],
        "subsidiary_branding": True,
        # The circulars page carries roughly 150 documents going back to 2008,
        # with no publication date anywhere in the page, the URL, or the link.
        # Two safeguards follow from that:
        #
        # silent_first_run records everything currently on the page as seen and
        # emails nothing, so go-live does not produce a 150-item batch.
        #
        # year_lookback reads the year out of the title ("... of 2026") and
        # drops anything older than that many years back. This runs on EVERY
        # run, not just the first, which is the NAICOM lesson. Titles with no
        # year are KEPT, never dropped, because losing a real circular is far
        # worse than an extra email.
        "silent_first_run": True,
        "year_lookback":    1,
        # Everything on this page is a numbered circular, so the deterministic
        # instrument check catches all of them and no AI classification calls
        # are made. The noise list is deliberately empty rather than
        # speculative. Add entries only if real noise appears in live runs.
        "noise_keywords": [],
        "instrument_keywords": [
            "circular", "directive", "guideline", "regulation", "notice",
            "prudential", "aml", "cft", "licence", "license", "revocation",
            "capital", "supervis",
        ],
    },
    "botswana": {
        "country":      "Botswana",
        "subsidiary":   "Access Bank Botswana Limited",
        "regulator":    "Bank of Botswana",
        "short_name":   "BoB",
        "base_url":     "https://www.bankofbotswana.bw",
        "feeds": [],
        # Two sources, combined into one monitor.
        #
        # The circulars page holds the formal instruments but is nearly
        # dormant; its newest item dates from 2020. On its own it would send
        # almost nothing. The press releases page is where Bank of Botswana
        # actually publishes now, including the public notices that carry
        # regulatory weight, so both are needed for real coverage.
        "listing_pages": [
            {"listing_page":
                "https://www.bankofbotswana.bw/index.php/content/circulars-and-directives",
             # Anchor mode: titles sit in the link text on this page.
             "listing_anchor_pattern":
                r'<a\b[^>]*href=["\']([^"\']+\.pdf[^"\']*)["\'][^>]*>(.*?)</a>',
             "listing_table_mode": False},
            {"listing_page":
                "https://www.bankofbotswana.bw/index.php/press-releases",
             # Table mode: a Drupal table whose first column is a <time>
             # element with a real ISO date, second column the title, third the
             # English PDF, fourth a Setswana translation of the same document.
             # Only the first PDF per row is taken, so the translation does not
             # arrive as a duplicate.
             "listing_table_mode": True,
             "listing_title_cell_marker": "views-field-title",
             "listing_anchor_pattern": ""},
        ],
        "language":     "English",
        "state_file":   "seen_botswana.json",
        # Botswana flag: light blue, black, white.
        "flag_colors":  ["#75AADB", "#000000", "#FFFFFF"],
        "subsidiary_branding": True,
        # Several archived circulars on this site are scanned images.
        "read_scanned": True,
        # Real ISO publication dates are supplied on the press releases page,
        # so the standard 90-day age filter applies. No silent first run and no
        # year filter are needed here, unlike Kenya.
        #
        # The circulars page carries no dates, but it holds only seven items
        # and they are all genuine instruments, so letting them through on the
        # first run is acceptable and arguably useful as a baseline.
        #
        # Noise: the press releases page also carries monetary policy
        # statements, credit rating news, the Governor's engagements, and
        # market data. These are not regulatory instruments for Access Bank
        # Botswana. As always, keep these phrases specific, and note the
        # instrument check still runs FIRST, so a genuine directive whose title
        # happens to contain one of these words is still kept.
        "noise_keywords": [
            "monetary policy committee", "monetary policy statement",
            "credit rating", "s&p global", "moody", "fitch",
            "governor participated", "governor attended", "speech",
            "exchange rate", "pula exchange", "monthly financial position",
            "economic and financial statistics", "statistics bulletin",
            "business expectations survey", "public perception",
            "vacancy", "vacancies", "tender", "procurement",
            "annual report", "quarterly report",
        ],
        "instrument_keywords": [
            "circular", "directive", "guideline", "regulation",
            "public notice", "notice to banks", "determination",
            "prudential", "aml", "cft", "licence", "license", "revocation",
            "capital adequacy", "supervis", "basel", "ifrs",
        ],
    },
    "tanzania": {
        "country":      "Tanzania",
        "subsidiary":   "Access Bank Tanzania Limited",
        "regulator":    "Bank of Tanzania",
        "short_name":   "BoT",
        "base_url":     "https://www.bot.go.tz",
        "feeds": [],
        # Bank of Tanzania files publications into numbered categories, which
        # lets us select exactly the regulatory ones by URL and simply never
        # fetch the rest. Speeches, economic bulletins, statistical reports,
        # working papers and annual reports all live under other category
        # numbers and are excluded by not being listed here, which is cleaner
        # than filtering them out by keyword afterwards.
        "listing_pages": [
            {"listing_page": "https://www.bot.go.tz/Publications/Filter/39"},   # Circulars
            {"listing_page": "https://www.bot.go.tz/Publications/Filter/38"},   # Regulations
            {"listing_page": "https://www.bot.go.tz/Publications/Filter/40"},   # Guidelines
            {"listing_page": "https://www.bot.go.tz/PressRelease"},             # Public Notices
        ],
        "listing_table_mode": True,
        "title_from_anchor":  True,
        # Every Bank of Tanzania document is named YYYYMMDD plus a timestamp,
        # e.g. 2026080619034782.pdf. Reading the date from the filename avoids
        # a real ambiguity: the publications pages render dates as "04 May
        # 2026" while Public Notices renders them as "8/6/2026", and the latter
        # is month-first. Guessing wrong would misdate items by up to eleven
        # months and silently defeat the age filter. The filename is
        # unambiguous and consistent across every page.
        "date_from_filename": True,
        # Titles carry a trailing category label, e.g. "Directives on Foreign
        # Exchange Operations - Circulars". Stripped for readability.
        "title_strip_suffixes": [
            "Circulars", "Regulations", "Guidelines", "Acts", "Rules",
            "Frameworks", "Procedures",
        ],
        "language":     "English",
        "state_file":   "seen_tanzania.json",
        # Tanzania flag: green, black, light blue.
        "flag_colors":  ["#1EB53A", "#000000", "#00A3DD"],
        "subsidiary_branding": True,
        # Real dates are available, so the standard 90-day age filter applies.
        # This matters here: the Public Notices page carries the entire archive
        # of 423 documents on a single page, and the age filter is what keeps
        # that from becoming a first-run flood.
        #
        # HARD EXCLUSIONS. These run BEFORE the instrument check, and are the
        # one place a title containing "notice" or "guideline" can still be
        # dropped. Necessary here because Bank of Tanzania labels scholarships,
        # scrap equipment auctions and securities calendars exactly the same
        # way it labels prudential directives.
        #
        # Every phrase below could not plausibly appear in a genuine instrument
        # imposing obligations on a bank. Do not add anything broader. In
        # particular, never add "fees and charges", "licence" or "supervision",
        # all of which appear in real Tanzanian circulars.
        #
        # Every exclusion is logged by title, so a wrong drop is visible.
        "hard_exclude_keywords": [
            "scholarship", "memorial lecture", "memorial masters",
            "vacancy", "vacancies", "aptitude test", "internship",
            "mnada",                      # Swahili: public auction
            "issuance calendar", "issuance calender",
            "mortgage market update",
            "nanenane",                   # agricultural exhibition
            "commemorative coin", "commemorative coins",
        ],
        # Noise. The chosen categories are mostly clean, but three kinds of
        # item still slip in: Swahili duplicates of English documents, World
        # Bank project paperwork filed under Guidelines, and scholarship or
        # recruitment notices. Public Notices additionally carries monetary
        # policy statements, auction results and securities calendars.
        #
        # The Swahili entries are worth a word. They are the same regulatory
        # content in translation, so dropping them loses nothing, and keeping
        # them would deliver every instrument twice. "kanuni" (regulations),
        # "tangazo" (notice), "mwongozo" (guideline) and "waraka" (circular)
        # identify them reliably.
        "noise_keywords": [
            # Swahili duplicates of English documents
            "kanuni za", "tangazo", "mwongozo", "waraka", "taarifa kwa umma",
            # Monetary policy, markets and statistics
            "monetary policy committee", "monetary policy statement",
            "issuance calendar", "auction", "treasury bill", "treasury bond",
            "yield curve", "exchange rate", "economic bulletin",
            "financial position", "communiqu",
            # Recruitment, scholarships and internal administration
            "scholarship", "vacancy", "vacancies", "recruitment", "internship",
            "memorial", "tender", "procurement", "expression of interest",
            # Project documentation, not regulatory instruments
            "stakeholder engagement plan", "environment and social management",
            "p500471", "survey of companies", "public holidays",
        ],
        "instrument_keywords": [
            "circular", "directive", "guideline", "regulation", "notice",
            "framework", "licence", "license", "revocation", "prudential",
            "aml", "cft", "supervis", "capital", "basel", "compliance",
        ],
    },
    "uk": {
        "country":      "United Kingdom",
        "subsidiary":   "The Access Bank UK Limited",
        # Two regulators, not one. The PRA (within the Bank of England)
        # handles prudential authorisation; the FCA handles conduct. Both
        # matter, so both feeds are combined.
        "regulator":    "PRA and FCA",
        "short_name":   "PRA/FCA",
        "base_url":     "https://www.bankofengland.co.uk",
        "feeds": [
            "https://www.bankofengland.co.uk/rss/news",
            "https://www.fca.org.uk/news/rss.xml",
        ],
        # Merge both feeds rather than taking the first that responds.
        "combine_feeds": True,
        # The Bank of England publications feed is deliberately NOT included.
        # It is a research feed: staff working papers, weekly reports, and
        # monetary policy material. In a sample of twenty items, none imposed
        # an obligation on a UK bank, and any supervisory item appearing there
        # also appears in the news feed.
        "language":     "English",
        "state_file":   "seen_uk.json",
        # Union Flag: red, white, blue.
        "flag_colors":  ["#C8102E", "#FFFFFF", "#012169"],
        "subsidiary_branding": True,
        # REQUIRED KEYWORDS. The UK is the only country using this gate, and it
        # inverts the usual logic.
        #
        # Everywhere else, regulators publish little that is not regulatory, so
        # the monitor assumes relevance and filters noise out. The Bank of
        # England and the FCA publish research papers, court and committee
        # minutes, staff appointments, the Governor's letters to newspapers,
        # and enforcement news about other firms. Only a minority of items bear
        # on The Access Bank UK Limited.
        #
        # A title must contain one of these to pass at all. This will
        # occasionally miss something relevant phrased unusually, which is a
        # deliberate trade for a monitor the team will actually read. Every
        # dropped item is logged.
        # Live testing against 70 real feed items showed the first version of
        # this list caught the formally worded instruments but missed items
        # phrased as announcements: the joint statement on frontier AI and
        # cyber resilience, the tokenisation vision, the T+1 settlement
        # readiness piece, and the equity market transparency reforms. All of
        # those carry supervisory direction for a UK bank. The announcement
        # vocabulary below was added for that reason.
        "require_keywords": [
            # Formal instruments and the regulators themselves
            "pra ", "prudential", "supervis", "capital requirement",
            "consultation paper", "consultation", "policy statement",
            "supervisory statement", "statement of policy", "joint statement",
            "rulebook", "handbook", "memorandum of understanding",
            "directive", "regulation", "rules", "regime", "reforms",
            # Financial crime
            "aml", "money laundering", "financial crime", "sanctions",
            # Operational and technology risk
            "operational resilience", "resilience", "cyber",
            "critical third part", "outsourcing", "third party risk",
            # Reporting and conduct
            "reporting requirement", "transaction reporting",
            "consumer duty", "senior manager", "smcr",
            # Prudential and market infrastructure
            "basel", "liquidity", "stress test", "resolution",
            "authorisation", "authorised firm", "annex 1",
            "settlement", "tokenis", "market transparency",
            "ring-fence", "ring fence",
        ],
        # HARD EXCLUSIONS, applied before anything else. These strip out the
        # committee minutes, correspondence and appointments that would
        # otherwise slip through on a keyword match.
        "hard_exclude_keywords": [
            "minutes of the", "committee minutes", "record –", "record -",
            "letter from the governor", "letter to the governor",
            "speech", "appoints", "appointment of chair",
            "weekly report", "quarterly report", "annual report",
            "agents' summary", "decision maker panel",
            "market participants survey", "turnover survey",
            "podcast", "blog", "media library", "events",
            "monetary policy summary", "monetary policy report",
            "bank rate", "asset purchase facility",
        ],
        # Enforcement against named third parties is news rather than an
        # obligation, so it is treated as noise. FCA statements signalling
        # supervisory direction still pass, because they do not use this
        # phrasing.
        "noise_keywords": [
            "enters administration", "fines ", "bans ", "banned",
            "censures", "tribunal upholds", "charged with",
            "convicted", "sentenced", "prosecut",
        ],
        # "handbook" was removed from this list. It appeared in "Making
        # compliance simpler: opening up the FCA Handbook through our new API",
        # a developer blog post, which was then kept automatically without any
        # AI judgement. Items mentioning the Handbook still pass the required
        # keyword gate and reach the AI, which is the right level of scrutiny.
        "instrument_keywords": [
            "policy statement", "supervisory statement", "consultation paper",
            "statement of policy", "directive", "rulebook",
            "prudential", "capital requirement", "regime",
        ],
    },
    "mozambique": {
        "country":      "Mozambique",
        "subsidiary":   "Access Bank Mozambique",
        "regulator":    "Banco de Moçambique",
        "short_name":   "BM",
        "base_url":     "https://www.bancomoc.mz",
        "feeds": [],
        # Banco de Moçambique files everything into one "normativos" listing of
        # 317 documents, filterable by category. Requesting only Avisos and
        # Circulares by URL excludes speeches, public tenders, statistical
        # bulletins and monetary policy communiqués without needing a keyword
        # list, the same approach used for Tanzania.
        #
        # PAGINATION: the page parameter selects a page of five results, it
        # does NOT accumulate. An earlier reading of the "10 de 317 resultados"
        # counter suggested otherwise, and requesting page=3 fetched the third
        # page of five, silently missing everything published since. Pages 1
        # and 2 of each category are fetched instead, giving the ten most
        # recent per category, which is ample for a daily run.
        "listing_pages": [
            {"listing_page": "https://www.bancomoc.mz/pt/o-banco/normativos/"
                             "?category=Avisos&page=1"},
            {"listing_page": "https://www.bancomoc.mz/pt/o-banco/normativos/"
                             "?category=Avisos&page=2"},
            {"listing_page": "https://www.bancomoc.mz/pt/o-banco/normativos/"
                             "?category=Circulares&page=1"},
            {"listing_page": "https://www.bancomoc.mz/pt/o-banco/normativos/"
                             "?category=Circulares&page=2"},
        ],
        # Block mode: each item is a <div class="download"> holding the link,
        # a date paragraph and a title paragraph.
        "listing_block_pattern":
            r'<div class="download">(.*?)</div>',
        "listing_block_title_pattern":
            r'<p class="download__title">(.*?)</p>',
        "listing_block_date_pattern":
            r'<p class="download__date">(.*?)</p>',
        # Portuguese. The analysis prompt already detects this and instructs
        # Claude to write the briefing in English while leaving the document
        # title in its original language, so the link and the title still match
        # what the reader will see on the regulator's site.
        "language":     "Portuguese",
        "state_file":   "seen_mozambique.json",
        # Mozambique flag: green, black, red.
        "flag_colors":  ["#009739", "#000000", "#D21034"],
        "subsidiary_branding": True,
        # Real dates are supplied in day-month-year order, so the standard
        # 90-day age filter applies. No silent first run is needed.
        #
        # Portuguese instrument vocabulary. "Aviso" is a notice with binding
        # force, "circular" the same as in English, "decreto" a decree,
        # "regulamento" a regulation, "despacho" an official order.
        "noise_keywords": [],
        "instrument_keywords": [
            "aviso", "circular", "decreto", "lei ", "regulament",
            "despacho", "norma", "instru",
            # English equivalents, in case any item is published in English
            "notice", "directive", "regulation", "guideline",
        ],
    },
    "drc": {
        "country":      "Democratic Republic of Congo",
        "subsidiary":   "Access Bank D.R. Congo",
        "regulator":    "Banque Centrale du Congo",
        "short_name":   "BCC",
        "base_url":     "https://www.bcc.cd",
        # The site publishes an RSS feed at /feed.xml, but it carries the
        # Governor's engagements, staff decorations, recruitment adverts and
        # videos rather than regulatory instruments. The regulatory texts live
        # in the listing pages below instead.
        "feeds": [],
        # BCC issues "instructions" to banks; that is its equivalent of a
        # circular. Two audiences matter for Access Bank D.R. Congo: the banks
        # listing, and the factoring listing which carries instructions
        # applying to credit institutions engaged in that business.
        "listing_pages": [
            {"listing_page": "https://www.bcc.cd/intermediaires-financiers/"
                             "reglementation/textes-reglementaires/banques"},
            {"listing_page": "https://www.bcc.cd/intermediaires-financiers/"
                             "reglementation/textes-reglementaires/affacturage"},
        ],
        # A Next.js site, but the listing pages render real HTML: each item is
        # an anchor wrapping an <article>, with the reference in an <h3> and
        # the subject in a separate uppercase line above it.
        "listing_block_pattern":
            r'<a[^>]+href="(/intermediaires-financiers/reglementation/'
            r'textes-reglementaires/[a-z0-9\-]+/[a-z0-9\-]+)"[^>]*>(.*?)</article>',
        "listing_block_title_pattern": r"<h3[^>]*>(.*?)</h3>",
        # Titles are bare references like "INSTRUCTION N°63", which tell a
        # reader nothing on their own. The subject line sits in the div above
        # the heading and is appended, giving
        # "INSTRUCTION N°63: Relative au gouvernement d'entreprise".
        "listing_block_subject_pattern":
            r'<div class="truncate[^"]*"[^>]*>(.*?)</div>',
        "language":     "French",
        "state_file":   "seen_drc.json",
        # DR Congo flag: sky blue, red, yellow.
        "flag_colors":  ["#007FFF", "#CE1021", "#F7D618"],
        "subsidiary_branding": True,
        # No publication date appears on the listing, and reading one would
        # mean fetching all 31 detail pages on every run. So the seen list does
        # the work, and the first run is silent to avoid emailing the entire
        # back catalogue of instructions at go-live.
        #
        # The listing is ordered newest first (Instruction 63, 62, 61, 60),
        # which means genuinely new instructions appear at the top and are
        # caught on the run after they are published.
        "silent_first_run": True,
        # The page around each instruction is an exchange rate ticker, never
        # the instruction itself, so page text must not be used as a fallback.
        "no_page_fallback": True,
        # Every document tested on this site is a scanned image with no text
        # layer, so pages are rendered and read as images. Without this the
        # monitor could only ever report that a document exists.
        "read_scanned": True,
        # French instrument vocabulary. "Instruction" is the binding
        # instrument BCC issues to banks; "addendum" amends one.
        "noise_keywords": [],
        "instrument_keywords": [
            "instruction", "addendum", "circulaire", "directive",
            "règlement", "reglement", "arrêté", "arrete", "annexe",
            "avis", "décret", "decret", "loi ",
            # English equivalents, in case anything is published in English
            "notice", "regulation", "guideline",
        ],
    },
    "guinea": {
        "country":      "Guinea",
        "subsidiary":   "Access Bank Guinea S.A.",
        "regulator":    "Banque Centrale de la République de Guinée",
        "short_name":   "BCRG",
        "base_url":     "https://www.bcrg-guinee.org",
        # A WordPress site with a working feed carrying real publication dates,
        # so the standard 90-day age filter applies.
        "feeds": ["https://www.bcrg-guinee.org/feed/"],
        # The regulatory texts page was considered and rejected: it holds
        # eleven static compliance documents all uploaded in March 2025, a
        # reference library rather than a publication stream, and eight of the
        # eleven are labelled only "Consulter" so titles would be unusable.
        "language":     "French",
        "state_file":   "seen_guinea.json",
        # Guinea flag: red, yellow, green.
        "flag_colors":  ["#CE1126", "#FCD116", "#009460"],
        "subsidiary_branding": True,
        # Documents are rendered in a "dflip" flipbook, so the file path sits
        # in a JavaScript config rather than an anchor tag. The only two PDFs
        # that DO appear as anchors on these pages are sidebar furniture
        # (an org chart and a compliance policy) that appear on every page, so
        # without this pattern the monitor would confidently analyse the wrong
        # document on every single item.
        "pdf_in_script_pattern": r'"source"\s*:\s*"([^"]+?\.pdf)"',
        # The page body holds only navigation and contact details, so page
        # text must not be used as a fallback.
        "no_page_fallback": True,
        # Of six items tested, four had a readable text layer and two were
        # scans. The two scans were the genuinely regulatory ones, the
        # communiqué to money transfer institutions and the Swift notice, so
        # scanned reading is essential here rather than incidental.
        "read_scanned": True,
        # Speeches can mention a law ("Loi de Finances") and would then pass
        # the instrument check, so they are excluded before it runs.
        "hard_exclude_keywords": ["discours", "allocution"],
        # The feed mixes regulatory communiqués with the Governor's
        # engagements, IMF missions, staff awards and conference reports.
        "noise_keywords": [
            "discours", "intervention du gouverneur", "participation",
            "table ronde", "mission du fmi", "article iv",
            "distinction", "mérite", "merite", "nomination",
            "obligations du trésor", "obligations du tresor",
            "emission des obligations", "bons du trésor", "bons du tresor",
            "rapport annuel", "rapport de l'auditeur", "enquête", "enquete",
            "recrutement", "appel d'offres", "appels d'offres",
            "séminaire", "seminaire", "atelier", "formation",
            "politique monétaire", "politique monetaire",
        ],
        "instrument_keywords": [
            "communiqué", "communique", "instruction", "circulaire",
            "règlement", "reglement", "décision", "decision", "avis",
            "directive", "arrêté", "arrete", "loi ",
            # English equivalents, in case anything is published in English
            "notice", "regulation", "guideline",
        ],
    },
    "southafrica": {
        "country":      "South Africa",
        "subsidiary":   "Access Bank (South Africa) Limited",
        "regulator":    "South African Reserve Bank (Prudential Authority)",
        "short_name":   "PA",
        "base_url":     "https://www.resbank.co.za",
        # The SARB site is built in the browser from a search feed. That feed
        # is read directly here: no browser needed, and it carries real
        # publication dates, so the standard 90-day age filter applies.
        "json_sources": [
            {   # Everything the Prudential Authority publishes.
                "url": "https://www.resbank.co.za/bin/sarb/solr/searchForPublication"
                       "?operator=none&tagsListAuthored=SARB%3APublications%2Fprudential-authority"
                       "&childTagSelected=&parentTag=&rows=25&start=0&year=&sort=publishDate_desc",
                "list_key": "solrDocumentList",
                "title": "title", "link": "url", "date": "publishDate",
                "categories": "categories",
                # Insurer-only material: Access Bank South Africa is a bank.
                "exclude_categories": ["insurance sector data", "pa post insurance",
                                       "pa insurers", "pa statistics", "selected trends"],
            },
            {   # SARB circulars, mainly Exchange Control, which bind banks as
                # authorised dealers.
                "url": "https://www.resbank.co.za/bin/sarb/solr/searchForPublication"
                       "?operator=none&tagsListAuthored=SARB%3APublications%2Fcirculars"
                       "&childTagSelected=&parentTag=&rows=25&start=0&year=&sort=publishDate_desc",
                "list_key": "solrDocumentList",
                "title": "title", "link": "url", "date": "publishDate",
                "categories": "categories",
            },
        ],
        "feeds":        [],
        "language":     "English",
        "state_file":   "seen_southafrica.json",
        # South Africa flag: green, gold, red.
        "flag_colors":  ["#007749", "#FFB81C", "#DE3831"],
        "subsidiary_branding": True,
        # The feed holds a back catalogue with real dates, and 14 items fall
        # inside the 90-day window today. The first run records them silently
        # so go-live does not open with a bulk review email.
        "silent_first_run": True,
        # Sanctions and notices aimed at insurers, not banks.
        "hard_exclude_keywords": ["assurance limited", "insurance limited",
                                  "life limited", "life (pty)", "microinsurance", "insurer"],
        "noise_keywords": [
            "risk free rate", "equity symmetric", "banking sector trends",
            "speech", "address by", "annual report", "survey",
        ],
        "instrument_keywords": [
            "circular", "directive", "guidance note", "prudential standard",
            "joint standard", "communication", "notice", "sanction",
            "regulation", "exchange control",
        ],
    },
    "rwanda": {
        "country":      "Rwanda",
        "subsidiary":   "Access Bank (Rwanda) Plc",
        "regulator":    "National Bank of Rwanda",
        "short_name":   "BNR",
        "base_url":     "https://www.bnr.rw",
        # The BNR site is built in the browser. Each section loads its document
        # list from its own small JSON feed, read directly here. Every record
        # links straight to the PDF.
        "json_sources": [
            {"url": "https://www.bnr.rw/banking_laws",            # Banking laws and regulations
             "title": "name", "link": "file", "date": "date_last_modified"},
            {"url": "https://www.bnr.rw/regulatoryframeworks",    # Regulatory frameworks and guidelines
             "title": "name", "link": "file", "date": "date_last_modified"},
            {"url": "https://www.bnr.rw/regulatory_digest_laws",  # Regulatory digest and consultations
             "title": "name", "link": "file", "date": "date_last_modified"},
        ],
        "feeds":        [],
        "language":     "English",
        "state_file":   "seen_rwanda.json",
        # Rwanda flag: blue, yellow, green.
        "flag_colors":  ["#00A1DE", "#FAD201", "#20603D"],
        "subsidiary_branding": True,
        "read_scanned": True,
        # BNR gazette texts are trilingual: Kinyarwanda first, then English
        # and French. The usual 20,000 character cap stops inside the
        # Kinyarwanda section, so the English text is read in full here.
        "max_pdf_chars": 60000,
        # Dates are "last modified", and the feeds hold the full back
        # catalogue (79 items), so the first run records everything silently.
        "silent_first_run": True,
        # Rules for other sectors. Access Bank Rwanda is a commercial bank.
        "hard_exclude_keywords": ["insurers", "insurance business", "insurance sector",
                                  "pension", "microfinance", "dtmi"],
        "noise_keywords": [],
        "instrument_keywords": [
            "regulation", "directive", "guideline", "instruction", "circular",
            "law n", "law no", "notice",
        ],
    },
    "zambia": {
        "country":      "Zambia",
        "subsidiary":   "Access Bank Zambia Limited",
        "regulator":    "Bank of Zambia",
        "short_name":   "BoZ",
        "base_url":     "https://www.boz.zm",
        # The BoZ site is built in the browser on Drupal. Its regulatory
        # framework (Acts, Regulations, Directives, Guidelines, Circulars,
        # Orders) is read straight from Drupal's JSON:API, newest first, with
        # the PDF joined in from the file records.
        "json_sources": [
            {"url": "https://www.boz.zm/jsonapi/node/regulatory_framework"
                    "?sort=-created&page[limit]=30&include=field_regulatory_file",
             "jsonapi": True, "file_relationship": "field_regulatory_file",
             # "created" is when BoZ put it on the site, which is what tells
             # us it is new. The document's own date can be years older.
             "title": "title", "link": "_file_url", "date": "created"},
        ],
        "feeds":        [],
        "language":     "English",
        "state_file":   "seen_zambia.json",
        # Zambia flag: green, red, black.
        "flag_colors":  ["#198A00", "#DE2010", "#000000"],
        "subsidiary_branding": True,
        "read_scanned": True,
        # Seven items fall inside the 90-day window today, which would trip the
        # bulk review email. The first run records them silently.
        "silent_first_run": True,
        "hard_exclude_keywords": ["decision tree"],
        "noise_keywords": [],
        # Kept to whole phrases: a bare "act" or "order" would match
        # "impact" or "border".
        "instrument_keywords": [
            "circular", "directive", "regulation", "guideline", "rules",
            "order no", "statutory instrument", "framework",
        ],
    },
    "sierraleone": {
        "country":      "Sierra Leone",
        "subsidiary":   "Access Bank Sierra Leone Limited",
        "regulator":    "Bank of Sierra Leone",
        "short_name":   "BSL",
        # The bare domain. www.bsl.gov.sl does not resolve.
        "base_url":     "https://bsl.gov.sl/",
        "feeds":        [],
        # A static site with no dates anywhere. New directives, guidelines and
        # notices appear as new PDF links on these pages, so the seen list does
        # the work and the first run is silent.
        "listing_pages": [
            {"listing_page": "https://bsl.gov.sl/"},
            {"listing_page": "https://bsl.gov.sl/Banking_Supervision.html"},
            {"listing_page": "https://bsl.gov.sl/Archive.html"},
        ],
        "listing_anchor_pattern": r'<a\b[^>]*href=["\']([^"\']+\.pdf)["\'][^>]*>(.*?)</a>',
        "silent_first_run": True,
        "read_scanned": True,
        "language":     "English",
        "state_file":   "seen_sierraleone.json",
        # Sierra Leone flag: green, white, blue.
        "flag_colors":  ["#1EB53A", "#FFFFFF", "#0072C6"],
        "subsidiary_branding": True,
        # The homepage mixes rules with tenders, calendars and reports.
        "hard_exclude_keywords": [
            "bidding doc", "procurement", "expression of interest", "reoi",
            "supply and installation", "supply of", "lot 1", "lot 2", "tender",
            "request for proposal", "rfp", "auction calendar", "mpc calendar",
            "annual report", "monetary policy report", "monetary policy statement",
            "organogram", "managing directors", "heads of commercial banks",
            "security features", "mapping report", "frequently asked", "faq",
            "template", "questionnaire", "assessment criteria",
            "financial stability report", "new generation currency",
        ],
        "noise_keywords": ["press release", "speech", "statement by"],
        "instrument_keywords": [
            "directive", "guideline", "regulation", "circular", "notice",
            "framework", "act ", "policy",
        ],
    },
    "gambia": {
        "country":      "The Gambia",
        "subsidiary":   "Access Bank (Gambia) Limited",
        "regulator":    "Central Bank of The Gambia",
        "short_name":   "CBG",
        "base_url":     "https://www.cbg.gm",
        "feeds":        [],
        # Laws, guidelines and directives for banks sit on the Banking
        # Supervision page with no dates. New uploads appear as new download
        # links. The news page was rejected: it is ceremonial.
        "listing_page": "https://www.cbg.gm/banking-supervision",
        # Each link holds the title, then a description and file size in
        # nested divs. Only the text before the first div is the title.
        "listing_anchor_pattern":
            r'<a class="brochure download" href="(/downloads-file/[^"]+)"[^>]*>'
            r'(?:\s*<span[^>]*></span>)?(.*?)<div',
        "silent_first_run": True,
        "read_scanned": True,
        "language":     "English",
        "state_file":   "seen_gambia.json",
        # Gambia flag: red, blue, green.
        "flag_colors":  ["#CE1126", "#0C1C8C", "#3A7728"],
        "subsidiary_branding": True,
        "noise_keywords": [],
        "instrument_keywords": [
            "guideline", "directive", "regulation", "act,", "act ", "circular",
            "notice", "manual",
        ],
    },
    "cameroon": {
        "country":      "Cameroon",
        "subsidiary":   "Access Bank Cameroon PLC",
        "regulator":    "Commission Bancaire de l'Afrique Centrale (COBAC)",
        "short_name":   "COBAC",
        "base_url":     "https://www.beac.int",
        "feeds":        [],
        # COBAC publishes through the BEAC website, which adds new rules late
        # and irregularly: a December 2024 regulation went up in February 2025,
        # and R-2025/02 on minimum capital is not posted at all yet. This
        # monitor catches what BEAC posts, whenever it posts it. It cannot
        # catch what BEAC never posts.
        "listing_pages": [
            {"listing_page": "https://www.beac.int/supervision-bancaire/reglements-de-cobac/"},
            {"listing_page": "https://www.beac.int/supervision-bancaire/instructions-de-cobac/"},
        ],
        # Only links inside the document tables. The sidebar repeats a few
        # old documents on every page and is ignored.
        "listing_anchor_pattern":
            r'<td>\s*<a href="([^"]+\.pdf)" title="T[^"]*">(.*?)</a>',
        "silent_first_run": True,
        "read_scanned": True,
        "language":     "French",
        "state_file":   "seen_cameroon.json",
        # Cameroon flag: green, red, yellow.
        "flag_colors":  ["#007A5E", "#CE1126", "#FCD116"],
        "subsidiary_branding": True,
        "noise_keywords": ["rapport annuel", "communiqué de presse", "communique de presse"],
        "instrument_keywords": [
            "règlement", "reglement", "instruction", "lettre circulaire",
            "décision", "decision", "circulaire",
        ],
    },
    "angola": {
        "country":      "Angola",
        "subsidiary":   "Access Bank Angola S.A.",
        "regulator":    "Banco Nacional de Angola",
        "short_name":   "BNA",
        "base_url":     "https://www.bna.ao",
        # The BNA site is built in the browser on top of a SharePoint search
        # service. The "Normas" list (Avisos, Directivas, Instrutivos) is read
        # straight from that service, newest first, with real publication
        # dates. Each document is served by the site's own file service from
        # its file name.
        "json_sources": [
            {"url": "https://www.bna.ao/service/rest/generic/sharepoint/v2/search",
             "post_body": {"url": "Normas", "parameters": {
                 "$top": 30, "$orderby": "DataDePublicacao desc",
                 "$filter": "Visualizar eq 1 and Idioma eq 'Português'",
                 "$select": "*,FileLeafRef"}},
             "title_template": "{Title}: {Assunto}",
             "link_template": "https://www.bna.ao/service/rest/file/getImg/v2?url=Normas/{FileLeafRef}",
             "date": "DataDePublicacao",
             "categories": "Instrumento"},
        ],
        "feeds":        [],
        "language":     "Portuguese",
        "state_file":   "seen_angola.json",
        # Angola flag: red, black, yellow.
        "flag_colors":  ["#CC092F", "#000000", "#FFCB00"],
        "subsidiary_branding": True,
        "read_scanned": True,
        # Several norms fall inside the 90-day window today. The first run
        # records them silently.
        "silent_first_run": True,
        "noise_keywords": [],
        "instrument_keywords": [
            "aviso", "directiva", "diretiva", "instrutivo", "lei ", "decreto",
            "regulamento", "circular",
        ],
    },
    "namibia": {
        "country":      "Namibia",
        "subsidiary":   "Access Bank Namibia Limited",
        "regulator":    "Bank of Namibia",
        "short_name":   "BoN",
        "base_url":     "https://www.bon.com.na",
        "feeds":        [],
        # A Kentico site. Each regulatory page holds a table of documents
        # served from /getattachment/<id>/.aspx addresses (PDFs without a .pdf
        # ending). New documents appear as new links, so the seen list does the
        # work and the first run is silent.
        "listing_pages": [
            {"listing_page": "https://www.bon.com.na/Regulations/Banking-Institutions-Amendment-Act-2010/Circulars.aspx"},
            {"listing_page": "https://www.bon.com.na/Regulations/Banking-Institutions-Amendment-Act-2010/Determinations.aspx"},
            {"listing_page": "https://www.bon.com.na/Regulations/Banking-Institutions-Amendment-Act-2010/Guidelines.aspx"},
            {"listing_page": "https://www.bon.com.na/Regulations/Banking-Institutions-Amendment-Act-2010/Regulations.aspx"},
            {"listing_page": "https://www.bon.com.na/Regulations/Banking-Institutions-Act-2023.aspx"},
            {"listing_page": "https://www.bon.com.na/Regulations/Payment-System-Management-Act-2003/Determinations.aspx"},
            {"listing_page": "https://www.bon.com.na/Regulations/Payment-System-Management-Act-2003/Directives.aspx"},
            {"listing_page": "https://www.bon.com.na/Bank/Exchange-Control/Exchange-Control-Circulars.aspx"},
        ],
        "listing_anchor_pattern":
            r'<a\b[^>]*href=["\']([^"\']*getattachment/[^"\']+)["\'][^>]*>(.*?)</a>',
        "silent_first_run": True,
        "read_scanned": True,
        "language":     "English",
        "state_file":   "seen_namibia.json",
        # Namibia flag: blue, red, green.
        "flag_colors":  ["#003580", "#D21034", "#009543"],
        "subsidiary_branding": True,
        # "BID" here means Banking Institutions Determination, so a bare
        # "bid " must never be used as a tender filter for Namibia.
        "hard_exclude_keywords": ["vacanc", "tender", "procurement"],
        "noise_keywords": ["travel information"],
        "instrument_keywords": [
            "circular", "determination", "guideline", "regulation", "directive",
            "bia ", "big-", "psd-", "notice", "act ",
        ],
    },
    # Future countries slot in here, e.g.:
    # "kenya": { ... },
    # "south_africa": { ... },
    #
    # Countries whose certificate chain is served correctly simply omit the
    # "ca_bundle" key and use certifi's trusted roots as normal.
}


# ─────────────────────────────────────────────
#  GENERAL CONFIGURATION
# ─────────────────────────────────────────────

# Each subsidiary's own mailing list. When SUBSIDIARY_ROUTING is switched on,
# that country's emails go TO this address, with Group Internal Audit in CC.
# A blank entry falls back to GROUP_RECIPIENTS (still with Internal Audit in CC).
SUBSIDIARY_MAILBOXES = {
    "angola":      "dai@ACCESSBANKPLC.com",
    "botswana":    "botswanainternalaudit@accessbankplc.com",
    "cameroon":    "Cameroon_Internal_Audit@ACCESSBANKPLC.com",
    "drc":         "Samuel.Gatundo@ACCESSBANKPLC.com; Georges.Methens@ACCESSBANKPLC.com; "
                   "Patricia.Kalangu@ACCESSBANKPLC.com; Glody.Moussa@ACCESSBANKPLC.com",
    "gambia":      "Aminata.Jaiteh@ACCESSBANKPLC.com; Aminata.Gibba@ACCESSBANKPLC.com; "
                   "Victor.Mendy@ACCESSBANKPLC.com",
    "ghana":       "ghanainternalaudit@accessbankplc.com",
    "guinea":      "SaaIsaac.Leno@ACCESSBANKPLC.com; safiatou.soumah@ACCESSBANKPLC.com",
    "kenya":       "kenyainternalaudit@accessbankplc.com",
    "mozambique":  "internalauditmoz@accessbankplc.com",
    "rwanda":      "Alice.Umulisa@ACCESSBANKPLC.com; Jackline.Mutesi@ACCESSBANKPLC.com; "
                   "Jeannette.Gahunga@ACCESSBANKPLC.com",
    "sierraleone": "sierraleoneinternalaudit@accessbankplc.com",
    "southafrica": "internalauditsouthafrica@accessbankplc.com; Halima.Dambha@ACCESSBANKPLC.com; "
                   "Seelan.Chetty@ACCESSBANKPLC.com; EdwardB@accessbankplc.com; "
                   "Siyabonga.Nhlapo@Accessbankplc.com; Bohtle.Sibindane@Accessbankplc.com; "
                   "Mogie.Govender@Accessbankplc.com; Andile.Lose@AccessBankplc.com; "
                   "Silindile.Dhlamini@AccessBankplc.com; Hendrieka.Noah@AccessBankplc.com; "
                   "Megan.Lapan@AccessBankplc.com; Thandeka.Sibanyoni@AccessBankplc.com; "
                   "Nhlakanipho.Kunene@AccessBankplc.com; RobertsS@AccessBankplc.com; "
                   "Beulah.Zwane@AccessBankplc.com; Basetsana.Motitsoe@AccessBankplc.com; "
                   "Yolande.Myburgh@AccessBankplc.com",
    "tanzania":    "internalaudittanzania@accessbankplc.com",
    "zambia":      "ZambiaInternalAudit2@ACCESSBANKPLC.com",
    "namibia":     "Henriette.Kido@ACCESSBANK.na; Jason.Shaanika@accessbank.na",
    # No subsidiary list supplied yet: falls back to GROUP_RECIPIENTS,
    # still with Group Internal Audit in CC.
    "uk":          "",
}

CONFIG = {
    "anthropic_api_key":  os.environ.get("ANTHROPIC_API_KEY", ""),
    "power_automate_url": os.environ.get("POWER_AUTOMATE_URL", ""),
    "recipients":         os.environ.get("GROUP_RECIPIENTS", ""),
    "review_recipients":  os.environ.get("GROUP_REVIEW_RECIPIENTS",
                                         os.environ.get("GROUP_RECIPIENTS", "")),
    # ON from handover (October 2026). Set the SUBSIDIARY_ROUTING secret to
    # "false" to send everything to GROUP_RECIPIENTS only again.
    "subsidiary_routing": os.environ.get("SUBSIDIARY_ROUTING", "true").lower() == "true",
    "group_cc":           os.environ.get("GROUP_CC", "InternalAudit@ACCESSBANKPLC.com"),
    "test_mode":          os.environ.get("TEST_MODE", "false").lower() == "true",
    "claude_model":       "claude-haiku-4-5",
    "days_lookback":      90,
    "max_pdf_chars":      20000,
    "bulk_threshold":     5,
    # Scanned document reading. Only used where text extraction returns
    # nothing, and only for regulators that set "read_scanned": True.
    # Images cost several times what the same page costs as text, so pages are
    # capped. 1568px is the point beyond which Anthropic's vision models gain
    # no further detail, so rendering larger only spends tokens.
    "scanned_max_pages":        8,
    "scanned_image_long_edge":  1568,
    "log_file":           "group_monitor.log",

    # Brand colours, consistent with the Nigerian monitors
    "primary_color": "#003E7E",
    "primary_light": "#dbeafe",
    "footer_bg":     "#1e3a5f",
    "footer_text":   "#cfd8e3",
}

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[
        logging.FileHandler(CONFIG["log_file"], encoding="utf-8"),
        logging.StreamHandler(),
    ],
)
log = logging.getLogger(__name__)

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}

RSS_HEADERS = {**HEADERS, "Accept": "application/rss+xml, application/xml, text/xml, */*"}

FONT = "Arial, sans-serif"


# ─────────────────────────────────────────────
#  CERTIFICATE CHAIN HANDLING
# ─────────────────────────────────────────────

# Built once per run, then reused. Keyed by the configured extra-cert path.
_VERIFY_CACHE = {}


def resolve_verify(reg: dict):
    """Return the value to pass as requests' verify= for this regulator.

    If the regulator has no "ca_bundle" key, returns True, which means
    certifi's standard trusted roots. That is the normal case.

    If the regulator does have one, certifi's roots and the supplied
    intermediate are written to a single temporary bundle file and its path
    is returned. Verification remains fully enabled either way. This function
    never returns False and never disables verification.
    """
    extra = reg.get("ca_bundle")
    if not extra:
        return True

    if extra in _VERIFY_CACHE:
        return _VERIFY_CACHE[extra]

    if not os.path.exists(extra):
        log.error(f"Configured ca_bundle not found: {extra}")
        log.error("Falling back to certifi only. Requests to this regulator will "
                  "likely fail with SSL errors, which is the safe outcome.")
        _VERIFY_CACHE[extra] = True
        return True

    try:
        with open(certifi.where(), "r", encoding="utf-8") as f:
            bundle = f.read()
        with open(extra, "r", encoding="utf-8") as f:
            bundle = bundle.rstrip() + "\n" + f.read().strip() + "\n"

        safe_name = re.sub(r"[^A-Za-z0-9_.-]", "_", os.path.basename(extra))
        path = os.path.join(tempfile.gettempdir(), f"group_monitor_ca_{safe_name}")
        with open(path, "w", encoding="utf-8") as f:
            f.write(bundle)

        log.info(f"CA bundle: certifi plus {extra}")
        _VERIFY_CACHE[extra] = path
        return path
    except OSError as e:
        log.error(f"Could not build combined CA bundle: {e}")
        log.error("Falling back to certifi only.")
        _VERIFY_CACHE[extra] = True
        return True


# ─────────────────────────────────────────────
#  STATE
# ─────────────────────────────────────────────

def load_seen(state_file: str) -> set:
    if os.path.exists(state_file):
        with open(state_file, "r", encoding="utf-8") as f:
            return set(json.load(f))
    return set()


def save_seen(state_file: str, seen: set):
    with open(state_file, "w", encoding="utf-8") as f:
        json.dump(sorted(seen), f, indent=2)


# ─────────────────────────────────────────────
#  HELPERS
# ─────────────────────────────────────────────

def clean_html(text: str) -> str:
    if not text:
        return ""
    text = re.sub(r"<[^>]+>", " ", text)
    text = html.unescape(text)
    return re.sub(r"\s+", " ", text).strip()


def parse_rss_date(date_str: str):
    if not date_str:
        return None
    try:
        return parsedate_to_datetime(date_str.strip()).replace(tzinfo=None)
    except (ValueError, TypeError, AttributeError):
        return None


def is_pdf_url(url: str) -> bool:
    if not url:
        return False
    return urlparse(url).path.lower().endswith(".pdf")


def year_from_title(title: str):
    """Extract a publication year from a title like 'Banking Circular No. 1 of 2026'.

    Some regulators publish circulars as bare PDF links with no date anywhere in
    the page, the URL, or the file metadata. The only date signal is the year
    written into the title itself. Returns None when no year is present, and
    callers must treat None as 'keep', never as 'drop'.
    """
    m = re.search(r"\bof\s+(\d{4})\b", title, re.I)
    return int(m.group(1)) if m else None


def _extract_tag(block: str, tag: str) -> str:
    m = re.search(rf"<{tag}\b[^>]*>\s*<!\[CDATA\[(.*?)\]\]>\s*</{tag}>", block, re.S | re.I)
    if m:
        return m.group(1).strip()
    m = re.search(rf"<{tag}\b[^>]*>(.*?)</{tag}>", block, re.S | re.I)
    return m.group(1).strip() if m else ""


# ─────────────────────────────────────────────
#  FETCHING
# ─────────────────────────────────────────────

def fetch_from_feed(url: str, verify=True) -> list[dict]:
    """Try one RSS feed. Returns [] on any failure so the caller can fall back."""
    try:
        log.info(f"  Trying feed: {url}")
        resp = requests.get(url, headers=RSS_HEADERS, timeout=30, verify=verify)
        if resp.status_code != 200:
            log.info(f"    HTTP {resp.status_code}, skipping")
            return []
        if "<rss" not in resp.text.lower() and "<feed" not in resp.text.lower():
            log.info("    Not an RSS feed, skipping")
            return []
    except requests.RequestException as e:
        # SSL and connection errors land here. Logged plainly, then we fall back.
        log.info(f"    {type(e).__name__}: {str(e)[:120]}")
        return []

    blocks = re.findall(r"<item\b[^>]*>(.*?)</item>", resp.text, re.S | re.I)
    items = []
    for b in blocks:
        title = html.unescape(_extract_tag(b, "title"))
        link = html.unescape(_extract_tag(b, "link"))
        if not title or not link:
            continue
        pub = _extract_tag(b, "pubDate")
        date = parse_rss_date(pub)
        cats = re.findall(r"<category[^>]*>(?:<!\[CDATA\[)?(.*?)(?:\]\]>)?</category>", b, re.S | re.I)
        items.append({
            "id":         link.strip().rstrip("/"),
            "title":      re.sub(r"\s+", " ", title).strip(),
            "link":       link.strip(),
            "date":       date,
            "date_str":   date.strftime("%d/%m/%Y") if date else "",
            "categories": [c.strip() for c in cats if c.strip()],
        })
    log.info(f"    Feed yielded {len(items)} items")
    return items


def fetch_from_listing(reg: dict, verify=True) -> list[dict]:
    """Fallback: scrape the notices listing page."""
    url = reg.get("listing_page")
    if not url:
        return []
    try:
        log.info(f"  Trying listing page: {url}")
        resp = requests.get(url, headers=HEADERS, timeout=30, verify=verify)
        if resp.status_code != 200:
            log.info(f"    HTTP {resp.status_code}")
            return []
        # Character encoding. requests guesses ISO-8859-1 whenever a server
        # omits the charset, which turns Portuguese and French accents into
        # mojibake ("POSIÇÃO" becomes "POSIÃ‡ÃƒO") in every email. Letting
        # requests sniff the actual encoding fixes this. Harmless for the
        # English sites, essential for the others.
        if resp.encoding is None or resp.encoding.lower() == "iso-8859-1":
            resp.encoding = resp.apparent_encoding or "utf-8"
    except requests.RequestException as e:
        log.info(f"    {type(e).__name__}: {str(e)[:120]}")
        return []

    page = resp.text

    # Block mode. Used where each item is a self-contained element carrying a
    # link, a date and a title in separate child elements, rather than a table
    # row or a bare anchor. Banco de Moçambique renders each normativo as a
    # <div class="download"> holding <p class="download__date"> and
    # <p class="download__title">.
    #
    # The config supplies three regexes: one to split the page into blocks, one
    # to find the date inside a block, and one to find the title.
    if reg.get("listing_block_pattern"):
        items, seen_links = [], set()
        for match in re.findall(reg["listing_block_pattern"], page, re.S | re.I):
            # The pattern may capture one group (the block) or two (href then
            # block). Banque Centrale du Congo wraps each item in an anchor, so
            # the link lives in the opening tag rather than inside the block.
            if isinstance(match, tuple):
                href, block = match[0], match[1]
            else:
                href, block = "", match
                hm = re.search(r'href=["\']([^"\']+)["\']', block, re.I)
                if hm:
                    href = hm.group(1)
            if not href:
                continue
            link = urljoin(reg["base_url"], html.unescape(href.strip()))
            if link in seen_links:
                continue
            seen_links.add(link)

            title = ""
            tm = re.search(reg["listing_block_title_pattern"], block, re.S | re.I)
            if tm:
                title = clean_html(tm.group(1))
            if not title:
                continue

            # Some regulators put only a reference number in the title, with
            # the actual subject in a separate line. Banque Centrale du Congo
            # titles items "INSTRUCTION N°63" and describes the subject
            # elsewhere, which on its own tells a reader nothing. Where a
            # subject pattern is configured, it is appended.
            sub_pat = reg.get("listing_block_subject_pattern")
            if sub_pat:
                sm = re.search(sub_pat, block, re.S | re.I)
                if sm:
                    subject = clean_html(sm.group(1))
                    if subject and subject.lower() not in title.lower():
                        title = f"{title}: {subject}"

            date = None
            dm = re.search(reg.get("listing_block_date_pattern", r"(?!x)x"),
                           block, re.S | re.I)
            if dm:
                raw = clean_html(dm.group(1))
                # Day first, e.g. 11-08-2026. Portuguese and most non-US
                # regulators use this order.
                d = re.search(r"(\d{1,2})[-/](\d{1,2})[-/](20\d{2})", raw)
                if d:
                    try:
                        date = datetime(int(d.group(3)), int(d.group(2)), int(d.group(1)))
                    except ValueError:
                        date = None

            items.append({
                "id":         link.rstrip("/"),
                "title":      re.sub(r"\s+", " ", title).strip(),
                "link":       link,
                "date":       date,
                "date_str":   date.strftime("%d/%m/%Y") if date else "",
                "categories": [],
            })
        log.info(f"    Listing yielded {len(items)} items")
        return items

    # Table mode. Used where the listing is a proper HTML table carrying a
    # publication date, a title, and a document link in separate cells. This is
    # the richest source shape available: the date is machine readable, so the
    # standard age filter applies and no year-guessing is needed.
    #
    # Only the FIRST PDF link in each row is taken. Some regulators put a
    # translated copy of the same document in a later column (Bank of Botswana
    # supplies a Setswana version beside the English one), and taking every
    # link would deliver each item twice.
    if reg.get("listing_table_mode"):
        items, seen_links = [], set()
        for row in re.findall(r"<tr\b[^>]*>(.*?)</tr>", page, re.S | re.I):
            hrefs = re.findall(r'<a\b[^>]*href=["\']([^"\']+)["\']', row, re.I)
            doc = next((h for h in hrefs if ".pdf" in h.lower()), "")
            if not doc:
                continue
            link = urljoin(reg["base_url"], html.unescape(doc.strip()))
            if link in seen_links:
                continue
            seen_links.add(link)

            # Publication date. Three sources, tried in order of reliability.
            date = None

            # 1. An ISO <time> element, e.g. 2026-08-20T12:00:00Z (Botswana).
            dm = re.search(r'<time[^>]*datetime=["\'](\d{4}-\d{2}-\d{2})', row, re.I)
            if dm:
                try:
                    date = datetime.strptime(dm.group(1), "%Y-%m-%d")
                except ValueError:
                    date = None

            # 2. A YYYYMMDD prefix on the document filename (Bank of Tanzania
            #    names every file 2026080619034782.pdf, being the date plus a
            #    timestamp). This is preferred over the displayed date because
            #    it carries no ambiguity: Tanzania renders dates as 8/6/2026 on
            #    one page and 06 Aug 2026 on another, and month-first versus
            #    day-first cannot be told apart from the digits alone. The
            #    filename always reads year, month, day.
            if date is None and reg.get("date_from_filename"):
                fm = re.search(r"/(\d{4})(\d{2})(\d{2})\d*\.pdf", doc, re.I)
                if fm:
                    y, mth, d = (int(g) for g in fm.groups())
                    try:
                        date = datetime(y, mth, d)
                    except ValueError:
                        date = None

            # 3. A plain text date in one of the cells, e.g. 04 May 2026.
            if date is None:
                tm2 = re.search(
                    r"\b(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)"
                    r"[a-z]*\s+(20\d{2})\b", clean_html(row), re.I)
                if tm2:
                    try:
                        date = datetime.strptime(
                            f"{tm2.group(1)} {tm2.group(2)[:3].title()} {tm2.group(3)}",
                            "%d %b %Y")
                    except ValueError:
                        date = None

            # Title cell. Prefer the cell the config points at, then fall back
            # to the longest text cell that is not a bare "Download" label.
            title = ""
            marker = reg.get("listing_title_cell_marker")
            if marker:
                tm = re.search(rf'<td[^>]*{re.escape(marker)}[^>]*>(.*?)</td>',
                               row, re.S | re.I)
                if tm:
                    title = clean_html(tm.group(1))
            if not title and reg.get("title_from_anchor"):
                # The title is the text of the document link itself, or its
                # title attribute where the link text is empty.
                am = re.search(
                    r'<a\b[^>]*href=["\'][^"\']+\.pdf[^"\']*["\'][^>]*>(.*?)</a>',
                    row, re.S | re.I)
                if am:
                    title = clean_html(am.group(1))
                if not title:
                    at = re.search(
                        r'<a\b[^>]*title=["\']([^"\']+)["\'][^>]*href=["\'][^"\']+\.pdf',
                        row, re.I)
                    if at:
                        title = clean_html(at.group(1))
            if not title:
                cells = [clean_html(c) for c in
                         re.findall(r"<td\b[^>]*>(.*?)</td>", row, re.S | re.I)]
                cells = [c for c in cells
                         if c and c.lower() not in ("download", "file", "pdf")]
                title = max(cells, key=len) if cells else ""
            if not title:
                name = html.unescape(doc.split("/")[-1])
                title = re.sub(r"\.pdf$", "", name, flags=re.I).replace("%20", " ").strip()
            if not title:
                continue

            # Strip a trailing category suffix. Bank of Tanzania appends the
            # section name to every title, e.g. "Directives on Foreign Exchange
            # Operations - Circulars", which reads awkwardly in an email.
            for suffix in reg.get("title_strip_suffixes", []):
                title = re.sub(rf"\s*[-–]\s*{re.escape(suffix)}\s*$", "",
                               title, flags=re.I)

            items.append({
                "id":         link.rstrip("/"),
                "title":      re.sub(r"\s+", " ", title).strip(),
                "link":       link,
                "date":       date,
                "date_str":   date.strftime("%d/%m/%Y") if date else "",
                "categories": [],
            })
        log.info(f"    Listing yielded {len(items)} items")
        return items

    # Anchor mode. Used where the listing links straight to PDFs and the real
    # title lives in the anchor text rather than in a URL slug. The pattern must
    # capture two groups: the href, then the link text.
    if reg.get("listing_anchor_pattern"):
        pairs = re.findall(reg["listing_anchor_pattern"], page, re.S | re.I)
        items, seen_links = [], set()
        for href, text in pairs:
            link = urljoin(reg["base_url"], html.unescape(href.strip()))
            if link in seen_links:
                continue
            seen_links.add(link)

            title = clean_html(text)
            # Generic link text tells the reader nothing, so use the filename.
            if title.lower().strip(" .:") in ("read more", "click here", "here",
                                               "download", "view", "more"):
                title = ""
            if not title:
                # Fall back to the filename, stripping the leading numeric file
                # ID and the extension.
                name = html.unescape(href.split("/")[-1])
                name = re.sub(r"^\d+_", "", name)
                title = re.sub(r"\.pdf$", "", name, flags=re.I).strip()
            # Drop a trailing file size, e.g. "PSD-3 Determination | 765 kB".
            title = re.sub(r"\s*\|\s*[\d.,]+\s*[kKmMgG]B.*$", "", title).strip()
            # A link with no text and no usable file name (Bank of Namibia
            # documents are all named ".aspx") has nothing to call it by.
            if not title or re.fullmatch(r"\.(aspx|pdf|html?)", title, re.I):
                continue

            items.append({
                "id":         link.rstrip("/"),
                "title":      re.sub(r"\s+", " ", title).strip(),
                "link":       link,
                "date":       None,     # no date published anywhere on the page
                "date_str":   "",
                "categories": [],
            })
        log.info(f"    Listing yielded {len(items)} items")
        return items

    links = re.findall(reg["listing_link_pattern"], page)
    links = [l for l in dict.fromkeys(links) if not l.rstrip("/").endswith("/notice")]

    items = []
    for link in links:
        slug = link.rstrip("/").split("/")[-1]
        title = slug.replace("-", " ").strip().title()
        items.append({
            "id":         link.strip().rstrip("/"),
            "title":      title,
            "link":       link.strip(),
            "date":       None,          # listing dates are unreliable to attribute
            "date_str":   "",
            "categories": [],
        })
    log.info(f"    Listing yielded {len(items)} items")
    return items


def parse_any_date(value):
    """Parse the date formats seen in regulator JSON feeds. Returns None if unknown."""
    if not value:
        return None
    v = str(value).strip()
    m = re.search(r'datetime="([^"]+)"', v)          # Drupal wraps dates in <time>
    if m:
        v = m.group(1)
    for fmt in ("%b %d, %Y, %I:%M:%S %p",            # SARB: Oct 1, 2026, 2:00:00 AM
                "%Y-%m-%dT%H:%M:%S.%fZ",            # BNR: 2026-08-26T22:00:00.000Z
                "%Y-%m-%dT%H:%M:%SZ",
                "%Y-%m-%d"):
        try:
            return datetime.strptime(v, fmt)
        except ValueError:
            pass
    try:
        return datetime.fromisoformat(v).replace(tzinfo=None)
    except ValueError:
        return None


class _Blank(dict):
    """A field missing from a record fills a template with nothing, not an error."""
    def __missing__(self, key):
        return ""


def fetch_from_json(reg: dict, src: dict, verify=True) -> list[dict]:
    """Read one JSON data feed, the same feed the regulator's own website uses.

    Several regulator sites (South Africa, Rwanda, Zambia) send an empty page
    and build the content in the browser from a JSON feed. Reading that feed
    directly gives clean titles, links and dates, with no browser needed.

    Each source maps the feed's own field names onto ours:
      url         the feed address
      list_key    where the list sits in the response (omit if the response IS the list)
      title, link, date, categories   field names in each record
      link_base   prefix for relative links
      exclude_categories   drop records whose categories contain any of these
    """
    url = src["url"]
    log.info(f"  Trying JSON feed: {url[:95]}")
    try:
        if src.get("post_body"):
            # Some feeds are search services that take the query in the body
            # of a POST request (Banco Nacional de Angola).
            r = requests.post(url, json=src["post_body"], timeout=40, verify=verify,
                              headers={**HEADERS, "Accept": "application/json",
                                       "Origin": reg["base_url"],
                                       "Referer": reg["base_url"] + "/"})
        else:
            r = requests.get(url, headers={**HEADERS, "Accept": "application/json"},
                             timeout=40, verify=verify)
        r.raise_for_status()
        data = r.json()
    except Exception as e:
        log.info(f"    JSON feed failed: {type(e).__name__}: {str(e)[:120]}")
        return []

    if src.get("jsonapi"):
        # Drupal JSON:API (Zambia). Records sit under "data" with their fields
        # in "attributes"; the document itself is a separate file record in
        # "included", joined through the named relationship.
        files = {f["id"]: (f.get("attributes", {}).get("uri") or {}).get("url", "")
                 for f in data.get("included", []) if isinstance(f, dict)}
        flat = []
        for rec in data.get("data", []):
            attrs = dict(rec.get("attributes", {}))
            rel = (rec.get("relationships", {}).get(src["file_relationship"], {}) or {}).get("data")
            if isinstance(rel, list):
                rel = rel[0] if rel else None
            attrs["_file_url"] = files.get(rel["id"], "") if isinstance(rel, dict) else ""
            flat.append(attrs)
        data = flat

    records = data.get(src["list_key"], []) if src.get("list_key") else data
    if not isinstance(records, list):
        log.info("    JSON feed returned no list")
        return []

    excl = [x.lower() for x in src.get("exclude_categories", [])]
    items = []
    for rec in records:
        if src.get("title_template"):
            # Built from several fields, e.g. "{Title}: {Assunto}".
            title = src["title_template"].format_map(_Blank(
                {k: clean_html(str(v or "")).strip() for k, v in rec.items()})).strip(" :")
        else:
            title = clean_html(str(rec.get(src["title"]) or "")).strip()
        if src.get("link_template"):
            # Built from fields, each made safe for a web address.
            link = src["link_template"].format_map(_Blank(
                {k: quote(str(v or "")) for k, v in rec.items()}))
            if "{" in src["link_template"] and link.endswith("="):
                link = ""
        else:
            link = str(rec.get(src["link"]) or "").strip()
        if not title or not link:
            continue
        link = urljoin(src.get("link_base", reg["base_url"]), link)
        cats_raw = str(rec.get(src.get("categories", ""), "") or "")
        if excl and any(x in cats_raw.lower() for x in excl):
            continue
        date = parse_any_date(rec.get(src.get("date", "")))
        items.append({
            "id":         link.rstrip("/"),
            "title":      re.sub(r"\s+", " ", title).strip(),
            "link":       link,
            "date":       date,
            "date_str":   date.strftime("%d/%m/%Y") if date else "",
            "categories": [c.strip() for c in re.split(r"[|>]", cats_raw) if c.strip()],
        })
    log.info(f"    JSON feed yielded {len(items)} items")
    return items


def fetch_items(reg: dict) -> list[dict]:
    """Try each configured feed in order, then fall back to the listing page(s).

    Some regulators split their material across more than one page. Bank of
    Botswana keeps circulars and directives on one page and public notices on
    another, and both matter. Where "listing_pages" is set, every page is
    fetched and the results combined, de-duplicated by link. Where only
    "listing_page" is set, behaviour is unchanged.
    """
    verify = resolve_verify(reg)

    if reg.get("json_sources"):
        combined, seen_ids = [], set()
        for src in reg["json_sources"]:
            for item in fetch_from_json(reg, src, verify=verify):
                if item["id"] in seen_ids:
                    continue
                seen_ids.add(item["id"])
                combined.append(item)
        log.info(f"  Combined across {len(reg['json_sources'])} JSON feed(s): "
                 f"{len(combined)} unique items")
        return combined

    # Some regulators split their output across several feeds that all matter.
    # The UK needs Bank of England news and FCA news together, since the PRA
    # and the FCA both regulate The Access Bank UK Limited. Where
    # "combine_feeds" is set, every feed is fetched and the results merged,
    # de-duplicated by link. Otherwise the original behaviour applies: try each
    # feed in order and take the first that yields anything.
    if reg.get("combine_feeds"):
        combined, seen_ids = [], set()
        for feed_url in reg.get("feeds", []):
            for item in fetch_from_feed(feed_url, verify=verify):
                if item["id"] in seen_ids:
                    continue
                seen_ids.add(item["id"])
                combined.append(item)
        if combined:
            log.info(f"  Combined across {len(reg['feeds'])} feed(s): "
                     f"{len(combined)} unique items")
            return combined
        log.info("  No feed yielded items, falling back to listing page(s)")
    else:
        for feed_url in reg.get("feeds", []):
            items = fetch_from_feed(feed_url, verify=verify)
            if items:
                return items

    pages = reg.get("listing_pages")
    if pages:
        combined, seen_ids = [], set()
        for page_cfg in pages:
            # Each entry may override listing settings for that page only.
            page_reg = {**reg, **page_cfg}
            for item in fetch_from_listing(page_reg, verify=verify):
                if item["id"] in seen_ids:
                    continue
                seen_ids.add(item["id"])
                combined.append(item)
        log.info(f"  Combined across {len(pages)} page(s): {len(combined)} unique items")
        return combined

    log.info("  No feed worked, falling back to listing page")
    return fetch_from_listing(reg, verify=verify)


# ─────────────────────────────────────────────
#  FILTERING
# ─────────────────────────────────────────────

def passes_required_keywords(title: str, reg: dict) -> bool:
    """For high-volume regulators, require a supervisory keyword to pass at all.

    Every other country in this file assumes an item is relevant unless proven
    otherwise, because their regulators publish little that is not regulatory.
    The UK inverts that. The Bank of England and the FCA publish research
    papers, committee minutes, staff appointments, the Governor's
    correspondence and enforcement news about other firms, and only a small
    minority of items impose anything on The Access Bank UK Limited.

    Where "require_keywords" is set, a title must contain at least one of those
    phrases or it is dropped without an AI call. This is a deliberate trade: it
    will occasionally miss something relevant that used unusual wording, in
    exchange for a monitor the team will actually read. It is used ONLY for
    regulators where the noise genuinely dominates, never as a general filter.

    Dropped items are logged in aggregate rather than individually, since the
    volume would otherwise swamp the run log.
    """
    required = reg.get("require_keywords")
    if not required:
        return True
    t = title.lower()
    return any(k in t for k in required)


def is_hard_excluded(title: str, reg: dict) -> bool:
    """Check phrases that run BEFORE the instrument check.

    This is the one place where a title containing "circular", "notice" or
    "guideline" can still be dropped, so the list must stay very narrow.

    It exists because some regulators label almost everything as a notice or a
    guideline, including material that has nothing to do with banking
    supervision. Bank of Tanzania publishes scholarship guidelines, auctions of
    scrap equipment, and government securities calendars under exactly the same
    labels as prudential directives, so the ordinary noise list never gets a
    chance to run.

    The bar for adding a phrase here is that it could not plausibly appear in
    the title of a genuine instrument imposing obligations on a bank. "Fees and
    charges" would fail that test and must never be added. "Scholarship" passes.

    Every exclusion is logged by name, so a wrongly dropped item is visible in
    the run log rather than disappearing silently.
    """
    t = title.lower()
    return any(k in t for k in reg.get("hard_exclude_keywords", []))


def is_noise(title: str, reg: dict) -> bool:
    t = title.lower()
    return any(k in t for k in reg.get("noise_keywords", []))


def is_obvious_instrument(title: str, reg: dict) -> bool:
    """Deterministic pre-check: an explicitly labelled instrument is always kept."""
    t = title.lower()
    return any(k in t for k in reg.get("instrument_keywords", []))


def classify_item(item: dict, reg: dict) -> bool:
    """Deterministic rules first, AI only for genuinely ambiguous items.

    Order matters. The required-keyword gate runs first where configured, then
    the hard exclusion, then the instrument check, then the noise check.

    The instrument check sits ahead of the noise check so that an explicitly
    labelled directive, notice, or guideline can never be silently discarded by
    a broad noise keyword. Silently dropping a real instrument is the worst
    failure mode for a compliance tool, so the instrument label wins.

    The required-keyword gate and the hard exclusion are the two deliberate
    exceptions to that. Both are kept narrow and both are logged. See
    passes_required_keywords and is_hard_excluded for why they exist.
    """
    if not passes_required_keywords(item["title"], reg):
        log.info(f"  SKIP (no supervisory keyword): {item['title'][:70]}")
        return False

    if is_hard_excluded(item["title"], reg):
        log.info(f"  HARD EXCLUDE (not a banking instrument): {item['title'][:70]}")
        return False

    if is_obvious_instrument(item["title"], reg):
        log.info(f"  RELEVANT (explicit instrument, deterministic): {item['title'][:60]}")
        return True

    if is_noise(item["title"], reg):
        log.info(f"  SKIP (routine publication): {item['title'][:65]}")
        return False

    prompt = f"""You are a banking compliance analyst at the group office of a Nigerian bank with subsidiaries across Africa. The {reg['regulator']} ({reg['country']}) has published this item. Decide whether it is RELEVANT for the Group Internal Audit team monitoring {reg['subsidiary']}.

ITEM TITLE: {item['title']}
CATEGORIES: {', '.join(item['categories']) if item['categories'] else 'none'}

RELEVANT: directives, circulars, notices, guidelines, frameworks, regulations, licensing or revocation actions, capital or prudential requirements, AML/CFT matters, supervisory or enforcement actions, anything imposing an obligation on banks.

NOT RELEVANT: routine market data (exchange rates, treasury bill results, gold coin pricing), ceremonial news, appointments, conferences, speeches, staff matters.

When in doubt, answer true. Missing a real directive is far worse than an extra notification.

Respond with ONLY this JSON, no other text:
{{"is_relevant": true or false, "reason": "one short sentence"}}"""

    try:
        resp = requests.post(
            "https://api.anthropic.com/v1/messages",
            headers={
                "x-api-key": CONFIG["anthropic_api_key"],
                "anthropic-version": "2023-06-01",
                "content-type": "application/json",
            },
            json={
                "model": CONFIG["claude_model"],
                "max_tokens": 200,
                "messages": [{"role": "user", "content": prompt}],
            },
            timeout=30,
        )
        resp.raise_for_status()
        text = resp.json()["content"][0]["text"].strip()
        if text.startswith("```"):
            text = text.split("```")[1]
            if text.startswith("json"):
                text = text[4:]
            text = text.strip()
        result = json.loads(text)
        keep = bool(result.get("is_relevant", True))
        log.info(f"  {'RELEVANT' if keep else 'SKIP'}: {result.get('reason','')[:90]}")
        return keep
    except Exception as e:
        log.error(f"  Classification failed: {e}. Defaulting to relevant (safer).")
        return True


# ─────────────────────────────────────────────
#  CONTENT + ANALYSIS
# ─────────────────────────────────────────────

def render_pdf_pages(raw: bytes, reg: dict) -> list[dict]:
    """Render a scanned PDF into images Claude can read.

    Some regulators publish every instrument as a photograph of paper with no
    text layer. Banque Centrale du Congo and Banque Centrale de la République
    de Guinée both do this on every document tested, and several Bank of
    Botswana circulars do too. pypdf correctly returns nothing for these, since
    there is genuinely no text to extract.

    This renders each page to a JPEG so the document can be read as an image
    instead. Returns a list of Anthropic image content blocks, or an empty list
    if rendering is unavailable or fails, in which case the caller falls back
    to reporting the item as unread.

    pypdfium2 is used rather than pdf2image because it ships as a
    self-contained wheel. pdf2image needs the poppler binaries installed on the
    machine, which would mean an extra apt-get step on every GitHub Actions run
    for every country, including the ones that never need it.

    Cost control matters here. Images cost several times what the same page
    costs as text, so pages are capped and resolution is held at the point
    beyond which Anthropic's vision models gain nothing.
    """
    try:
        import pypdfium2 as pdfium
    except ImportError:
        log.error("  pypdfium2 is not installed, cannot read scanned documents. "
                  "Add it to requirements.txt.")
        return []

    max_pages = reg.get("scanned_max_pages", CONFIG["scanned_max_pages"])
    long_edge = CONFIG["scanned_image_long_edge"]

    try:
        pdf = pdfium.PdfDocument(raw)
        total = len(pdf)
        if total > max_pages:
            log.info(f"  Scanned document has {total} pages, reading the first "
                     f"{max_pages} to control cost")
        blocks = []
        for n in range(min(total, max_pages)):
            img = pdf[n].render(scale=200 / 72).to_pil().convert("RGB")
            w, h = img.size
            if max(w, h) > long_edge:
                ratio = long_edge / max(w, h)
                img = img.resize((int(w * ratio), int(h * ratio)))
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=80)
            blocks.append({
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": "image/jpeg",
                    "data": base64.b64encode(buf.getvalue()).decode("ascii"),
                },
            })
        log.info(f"  Rendered {len(blocks)} page(s) as images for reading")
        return blocks
    except Exception as e:
        log.error(f"  Could not render scanned document: {str(e)[:120]}")
        return []


def find_pdf_in_page(page_html: str, base_url: str, reg: dict = None) -> str:
    # Some regulators do not link their documents with an anchor tag at all.
    # Banque Centrale de la République de Guinée renders each communiqué in a
    # "dflip" flipbook viewer, and the real file path sits in a JavaScript
    # config object as {"source":"https:\/\/...\/Transfert-dargent.pdf"}, with
    # escaped slashes. No href pattern will ever find it.
    #
    # Where a regulator sets "pdf_in_script_pattern", that is tried first. The
    # two PDF links that DO appear as anchors on those pages are sidebar
    # furniture that appears on every page, so finding the flipbook source is
    # not merely preferable, it is the difference between analysing the
    # document and analysing an unrelated policy manual.
    if reg and reg.get("pdf_in_script_pattern"):
        m = re.search(reg["pdf_in_script_pattern"], page_html, re.I)
        if m:
            found = m.group(1).replace("\\/", "/")
            return urljoin(base_url, html.unescape(found))

    pdfs = re.findall(r'href=["\']([^"\']*wp-content/uploads/[^"\']*\.pdf[^"\']*)["\']',
                      page_html, re.I)
    if not pdfs:
        pdfs = re.findall(r'href=["\']([^"\']+\.pdf[^"\']*)["\']', page_html, re.I)
    return urljoin(base_url, pdfs[0]) if pdfs else ""


def get_content(item: dict, reg: dict) -> dict:
    result = {"text": "", "source": "none", "images": []}
    verify = resolve_verify(reg)

    def extract_pdf(url):
        """Return (text, images). Exactly one will be populated, or neither.

        A readable PDF yields text. A scanned one yields rendered page images,
        but only where the regulator sets "read_scanned". Otherwise both are
        empty and the item is reported as unread.
        """
        try:
            log.info(f"  Downloading PDF: ...{url[-55:]}")
            r = requests.get(url, headers=HEADERS, timeout=60, verify=verify)
            r.raise_for_status()
            if not r.content.startswith(b"%PDF"):
                return "", []
            reader = PdfReader(io.BytesIO(r.content))
            txt = "\n".join((p.extract_text() or "") for p in reader.pages).strip()
            if len(txt) >= 150:
                return txt[:reg.get("max_pdf_chars", CONFIG["max_pdf_chars"])], []

            log.info("  PDF appears scanned (no extractable text layer)")
            if not reg.get("read_scanned"):
                return "", []
            return "", render_pdf_pages(r.content, reg)
        except Exception as e:
            log.error(f"  PDF failed: {str(e)[:110]}")
            return "", []

    if is_pdf_url(item["link"]):
        txt, imgs = extract_pdf(item["link"])
        if txt:
            return {"text": txt, "source": "pdf", "images": []}
        if imgs:
            return {"text": "", "source": "scan", "images": imgs}
        return result

    try:
        log.info(f"  Fetching page: {item['link'][:70]}")
        r = requests.get(item["link"], headers=HEADERS, timeout=30, verify=verify)
        r.raise_for_status()
        page = r.text
    except requests.RequestException as e:
        log.error(f"  Page fetch failed: {str(e)[:110]}")
        return result

    # Some sites serve documents from addresses with no .pdf ending (Central
    # Bank of The Gambia uses /downloads-file/<id>). If what came back is a
    # PDF, read it as one rather than as a web page.
    if r.content[:5] == b"%PDF-":
        txt, imgs = extract_pdf(item["link"])
        if txt:
            return {"text": txt, "source": "pdf", "images": []}
        if imgs:
            return {"text": "", "source": "scan", "images": imgs}
        return result

    pdf_url = find_pdf_in_page(page, reg["base_url"], reg)
    if pdf_url:
        txt, imgs = extract_pdf(pdf_url)
        if txt:
            return {"text": txt, "source": "pdf", "images": []}
        if imgs:
            return {"text": "", "source": "scan", "images": imgs}
        # A document was found but could not be read. Whether to fall back to
        # the page text depends entirely on the regulator, so it is opt-in.
        #
        # For most regulators the page IS the publication. An FCA press release
        # page carries the full article, plus some unrelated PDF link; if that
        # PDF cannot be read, the article text is exactly what should be
        # analysed. Refusing the fallback there turned fully readable UK items
        # into "DOCUMENT NOT ANALYSED".
        #
        # For others the page around a document link is only site furniture.
        # Banque Centrale du Congo's instruction pages yield an exchange rate
        # ticker and nothing about the instruction; Guinea's yield navigation
        # links. Analysing that produces confident, invented output. Those
        # regulators set "no_page_fallback" so an unreadable document is
        # reported honestly as unread instead.
        if reg.get("no_page_fallback"):
            log.info("  PDF found but unreadable. Not falling back to page text, "
                     "which is site furniture on this regulator's site.")
            return result
        log.info("  PDF found but unreadable. Falling back to page text.")

    body = re.sub(r"<(script|style|nav|header|footer)[^>]*>.*?</\1>", " ", page, flags=re.S | re.I)
    text = clean_html(body)[:6000]
    if len(text) > 200:
        return {"text": text, "source": "page", "images": []}
    return result


def analyse(item: dict, content: dict, reg: dict) -> dict:
    # NO CONTENT, NO ANALYSIS.
    #
    # If extraction failed, the only thing we hold is the title. Asking the AI
    # for a summary and three to five learning points on that basis produces
    # fluent, confident, invented content: it has nothing to summarise, so it
    # fills the shape from the title alone. That output then goes out under
    # Internal Audit's name, which is worse than sending nothing.
    #
    # Scanned image PDFs are the common cause. Several Bank of Botswana
    # circulars are scans with no extractable text layer.
    #
    # So when there is no content, return a deterministic block that states
    # plainly what happened and points the reader at the source. No AI call is
    # made, so nothing can be fabricated and no tokens are spent.
    images = content.get("images") or []
    if (content["source"] == "none" or not content["text"]) and not images:
        log.info("  NO CONTENT EXTRACTED: sending title and link only, no AI analysis. "
                 "The document is most likely a scanned image.")
        return {
            "summary": "The full text of this publication could not be read "
                       "automatically, so no summary is provided. This usually means "
                       "the document is a scanned image rather than searchable text. "
                       "Please open the document directly using the link below.",
            "learning_points": [
                "This item is listed here so that it is not missed, but its contents "
                "have not been analysed.",
                "Review the document at the link below and assess the implications for "
                f"{reg['subsidiary']} directly.",
            ],
            "call_to_action": [],
            "no_content": True,
        }

    if images:
        # The document itself is attached as images below the prompt. Telling
        # the model where the content is prevents it inventing a summary from
        # the title, which is what happened before this path existed.
        body = ("The full document is attached as page images. Read them and "
                "base your entire response on what they actually say. If a page "
                "is illegible, say so rather than guessing.")
        note = f"scanned, {len(images)} page image(s)"
    else:
        body = content["text"]
        note = content["source"]

    log.info(f"  Analysing ({note})")

    lang_note = ""
    title_field = ""
    is_foreign = reg.get("language", "English") != "English"
    json_extra = ', "title_english": "..."' if is_foreign else ""
    if is_foreign:
        lang_note = (
            f"\nThe source document is in {reg['language']}. Write your entire "
            "response in English. Do NOT translate the document title in the "
            "\"title_english\" field into anything other than English, and do not "
            "restate the original title there."
        )
        # A separate field, so the original title still appears in the email
        # exactly as the regulator published it. The translation sits beneath
        # it. Readers scanning the inbox should not have to parse Portuguese or
        # French to know whether an item concerns them, but the official name
        # must stay intact so it matches the regulator's site and can be cited.
        title_field = (
            '\n\n4. "title_english" — a faithful English translation of the '
            'document title only. One line, no commentary, no added words. '
            'If the title is already in English, return an empty string.'
        )

    prompt = f"""You are a banking compliance analyst at the group office of a Nigerian bank. The {reg['regulator']} ({reg['country']}) has published this item. Produce a professional briefing for the Group Internal Audit team, who oversee {reg['subsidiary']}.

ITEM TITLE: {item['title']}
DATE: {item['date_str'] or 'not stated'}

CONTENT:
{body}
{lang_note}

Produce JSON with these fields:

1. "summary": 2 to 3 sentences explaining what this addresses and what it requires.

2. "learning_points": 3 to 5 bullets on practical implications, requirements, deadlines, or what the group and subsidiary teams should know.

3. "call_to_action": specific actions if the item requires any, otherwise an empty list [].{title_field}

WRITING RULES (strict):
- Do NOT use em dashes. Use commas, periods, semicolons, or parentheses.
- Do NOT use phrases like "Based on the title" or "This appears to be".
- Do NOT use emojis.
- Plain professional English.
- Be specific with actual deadlines, amounts, and obligations present in the source.
- Do not fabricate specifics. If content was unavailable, say the document should be reviewed directly.
- Where useful, note the implication for the subsidiary specifically.

Respond with ONLY this JSON, no code fences:
{{"summary": "...", "learning_points": ["...", "...", "..."], "call_to_action": ["..."]{json_extra}}}"""

    try:
        resp = requests.post(
            "https://api.anthropic.com/v1/messages",
            headers={
                "x-api-key": CONFIG["anthropic_api_key"],
                "anthropic-version": "2023-06-01",
                "content-type": "application/json",
            },
            json={
                "model": CONFIG["claude_model"],
                "max_tokens": 1500,
                "messages": [{
                    "role": "user",
                    "content": ([{"type": "text", "text": prompt}] + images
                                if images else prompt),
                }],
            },
            timeout=180 if images else 90,
        )
        resp.raise_for_status()
        text = resp.json()["content"][0]["text"].strip()
        if text.startswith("```"):
            text = text.split("```")[1]
            if text.startswith("json"):
                text = text[4:]
            text = text.strip()
        data = json.loads(text)
        data.setdefault("summary", "")
        data.setdefault("learning_points", [])
        data.setdefault("call_to_action", [])
        data.setdefault("title_english", "")
        log.info(f"  Analysis complete: {len(data['learning_points'])} points, "
                 f"{len(data['call_to_action'])} actions")
        return data
    except Exception as e:
        log.error(f"  Analysis failed: {e}")
        return {
            "summary": f"A new publication has been issued by the {reg['regulator']}. "
                       "Please access the full document via the link below for complete details.",
            "learning_points": ["Review the full document at the link below"],
            "call_to_action": [],
        }


# ─────────────────────────────────────────────
#  EMAIL
# ─────────────────────────────────────────────

def build_block(item: dict, reg: dict) -> str:
    primary = CONFIG["primary_color"]
    ai = item["ai"]

    # Items whose text could not be extracted are labelled explicitly and use
    # neutral grey rather than the usual blue and amber. A reader scanning the
    # email must be able to tell at a glance which entries were actually read
    # and which were not.
    unread = ai.get("no_content", False)
    summary_label = "DOCUMENT NOT ANALYSED" if unread else "SUMMARY"
    summary_bg = "#f3f4f6" if unread else "#f1f5f9"
    summary_edge = "#9ca3af" if unread else primary
    summary_text_color = "#4b5563" if unread else primary
    points_label = "WHAT THIS MEANS FOR YOU" if unread else "KEY LEARNING POINTS"
    points_bg = "#f3f4f6" if unread else "#fef3c7"
    points_edge = "#9ca3af" if unread else "#ca8a04"
    points_text_color = "#4b5563" if unread else "#92400e"

    date_line = f"Date: {item['date_str']}" if item["date_str"] else \
                "Publication date not confirmed, recently published on the regulator's portal"

    learning = "".join(
        f'<li style="margin:6px 0; color:#374151; font-family:{FONT}; font-size:12pt; '
        f'line-height:1.6; text-align:justify;">{p}</li>'
        for p in ai.get("learning_points", [])
    )

    cta = ""
    if ai.get("call_to_action"):
        actions = "".join(
            f'<li style="margin:6px 0; color:#374151; font-family:{FONT}; font-size:12pt; '
            f'line-height:1.6; text-align:justify;">{a}</li>'
            for a in ai["call_to_action"]
        )
        cta = f"""
        <div style="background:#fee2e2; border-left:4px solid #b91c1c;
                    padding:14px 16px; margin:14px 0; border-radius:4px;">
            <p style="margin:0 0 8px 0; font-family:{FONT}; font-weight:bold;
                      color:#b91c1c; font-size:11pt;">CALL FOR ACTION</p>
            <ul style="margin:0; padding-left:20px;">{actions}</ul>
        </div>"""

    # English translation of the title, shown beneath the original for
    # non-English regulators. The official title stays first and unaltered so
    # it matches the regulator's own site and can be cited internally; the
    # translation is smaller and italic so it reads as a helper line rather
    # than competing with the real name.
    title_en = (ai.get("title_english") or "").strip()
    translated = ""
    if title_en and title_en.lower() != item["title"].strip().lower():
        translated = (
            f'<p style="margin:2px 0 0 0; color:#6b7280; font-family:{FONT}; '
            f'font-size:11pt; line-height:1.4; font-style:italic;">{title_en}</p>'
        )

    return f"""
    <div style="margin:0 0 24px 0; padding:20px; background:#fff;
                border:1px solid #e5e7eb; border-radius:10px; font-family:{FONT};">
        <h3 style="margin:0 0 2px 0; color:#0f172a; font-family:{FONT};
                   font-size:14pt; line-height:1.4; font-weight:bold;">{item['title']}</h3>
        {translated}
        <p style="margin:8px 0 14px 0; color:#6b7280; font-family:{FONT}; font-size:11pt;">
            {date_line}
        </p>

        <div style="background:{summary_bg}; border-left:4px solid {summary_edge};
                    padding:14px 16px; margin:14px 0; border-radius:4px;">
            <p style="margin:0 0 6px 0; font-family:{FONT}; font-weight:bold;
                      color:{summary_text_color}; font-size:11pt;">{summary_label}</p>
            <p style="margin:0; color:#374151; font-family:{FONT}; font-size:12pt;
                      line-height:1.6; text-align:justify;">{ai.get('summary','')}</p>
        </div>

        <div style="background:{points_bg}; border-left:4px solid {points_edge};
                    padding:14px 16px; margin:14px 0; border-radius:4px;">
            <p style="margin:0 0 8px 0; font-family:{FONT}; font-weight:bold;
                      color:{points_text_color}; font-size:11pt;">{points_label}</p>
            <ul style="margin:0; padding-left:20px;">{learning}</ul>
        </div>

        {cta}

        <p style="margin:14px 0 0 0; font-family:{FONT};">
            <a href="{item['link']}" style="color:{primary}; font-family:{FONT};
               font-weight:bold; font-size:12pt; text-decoration:none;">
               View full document on {urlparse(item['link']).netloc or urlparse(reg['base_url']).netloc}
            </a>
        </p>
    </div>"""


def build_email(items: list[dict], reg: dict) -> str:
    today = datetime.now().strftime("%d %B %Y")
    primary = CONFIG["primary_color"]
    blocks = "".join(build_block(i, reg) for i in items)
    count = len(items)
    intro = "a newly published item" if count == 1 else f"{count} newly published items"

    # Flag strip and subsidiary ribbon, shown only for cross-border subsidiary
    # monitors. Nigerian regulators (home country) omit both, so their emails
    # keep the plain navy header they have always had.
    flag_strip = ""
    ribbon = ""
    if reg.get("subsidiary_branding"):
        # Built as a table rather than divs because Outlook's Word rendering
        # engine handles table cell widths reliably and div percentages
        # unreliably. font-size:0 and an exact line-height stop Outlook adding
        # phantom vertical space around the non-breaking space.
        flag = reg.get("flag_colors") or [primary, primary, primary]
        width = round(100 / len(flag), 2)
        cells = "".join(
            f'<td width="{width}%" style="background:{c}; height:10px; line-height:10px; '
            f'font-size:0; mso-line-height-rule:exactly;">&nbsp;</td>'
            for c in flag
        )
        flag_strip = (
            '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" '
            'border="0" style="border-collapse:collapse; width:100%;">'
            f'<tr>{cells}</tr></table>'
        )

        ribbon = f"""
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0"
               border="0" style="border-collapse:collapse; width:100%;">
          <tr>
            <td style="background:#eef2f7; border-left:5px solid {flag[0]};
                       border-right:1px solid #e5e7eb; border-bottom:1px solid #e5e7eb;
                       padding:12px 24px; font-family:{FONT}; font-size:11pt;">
                <span style="color:{primary}; font-weight:bold;">
                    CROSS BORDER SUBSIDIARY MONITORING
                </span>
                <span style="color:#6b7280;">
                    &nbsp;|&nbsp; {reg['country']} &nbsp;|&nbsp; {reg['subsidiary']}
                </span>
            </td>
          </tr>
        </table>"""

    # Subtitle. Subsidiary emails carry the country in the ribbon, so the header
    # shows the date alone. Home-country emails put the entity here instead.
    subtitle = today if reg.get("subsidiary_branding") else f"{reg['subsidiary']} | {today}"

    # Header corners are rounded only when nothing sits above the header.
    header_radius = "" if reg.get("subsidiary_branding") else "border-radius:10px 10px 0 0;"

    role = reg.get("regulator_role", "the primary regulator of")
    footer_note = reg.get(
        "footer_note",
        "Note:  This is an automated notification from the Internal Audit "
        "Regulatory Circular Monitoring System."
    )

    return f"""
    <html><body style="font-family:{FONT}; background:#f3f4f6; padding:0; margin:0;">
      <div style="width:100%; margin:0;">

        {flag_strip}

        <div style="background:{primary}; padding:24px 28px; {header_radius} text-align:center;">
            <h2 style="margin:0; color:#fff; font-family:{FONT};
                       font-size:18pt; font-weight:bold;">
                {reg['regulator']} Regulatory Notification
            </h2>
            <p style="margin:8px 0 0 0; color:{CONFIG['primary_light']};
                      font-family:{FONT}; font-size:11pt;">
                {subtitle}
            </p>
        </div>

        {ribbon}

        <div style="background:#fff; padding:24px 28px;
                    border-left:1px solid #e5e7eb; border-right:1px solid #e5e7eb;">
            <p style="margin:0; color:#0f172a; font-family:{FONT};
                      font-size:12pt; line-height:1.6; text-align:justify;">
                Dear Team,<br><br>
                This is a regulatory update from the {reg['regulator']} ({reg['country']}),
                {role} {reg['subsidiary']}, regarding {intro}. Details are below.
            </p>
        </div>

        <div style="background:#f9fafb; padding:14px 28px;
                    border-left:1px solid #e5e7eb; border-right:1px solid #e5e7eb;">
            {blocks}
        </div>

        <div style="background:#fff; padding:24px 28px;
                    border-left:1px solid #e5e7eb; border-right:1px solid #e5e7eb;">
            <p style="margin:0; color:#0f172a; font-family:{FONT};
                      font-size:12pt; line-height:1.6;">Best regards.</p>
        </div>

        <div style="background:{CONFIG['footer_bg']}; padding:20px 28px;
                    color:{CONFIG['footer_text']};
                    font-family:{FONT}; font-size:11pt; text-align:center; line-height:1.6;">
            {footer_note}
        </div>

        <!-- Credit band, full width, Access orange, on every subsidiary email. -->
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"
               style="border-collapse:collapse;">
          <tr><td bgcolor="#EF7D00" style="background:#EF7D00; padding:3px 28px;
                 border-radius:0 0 10px 10px; text-align:center; font-family:{FONT};
                 font-size:9pt; line-height:1.2; color:#ffffff; letter-spacing:0.3px;">
            Developed by <b>James Orji</b>
          </td></tr>
        </table>

      </div>
    </body></html>
    """


def send(items: list[dict], reg: dict, review_mode: bool = False):
    # Country-first subject line. This distinguishes subsidiary emails from the
    # Nigerian monitors in the inbox list, and groups them by country when
    # Outlook sorts alphabetically.
    if reg.get("subsidiary_branding"):
        prefix = f"{reg['country']} | {reg['regulator']}"
    else:
        prefix = f"New {reg['short_name']}"
    if len(items) == 1:
        title = items[0]["title"]
        subject = f"{prefix} Update: " + \
                  (title if len(title) <= 70 else title[:67] + "...")
    else:
        subject = f"{prefix} Updates: {len(items)} New Items"

    body = build_email(items, reg)

    if review_mode:
        subject = f"[REVIEW REQUIRED] {subject}"
        body = (
            '<div style="background:#b45309; color:#ffffff; padding:14px 18px; '
            f'font-family:{FONT}; font-size:12pt; line-height:1.6; text-align:justify;">'
            'REVIEW REQUIRED: An unusually large batch was detected in a single run, which '
            'normally indicates a re-listing on the regulator portal rather than genuine new '
            'publications. These items have NOT been sent to the group distribution list. '
            'Please review and forward only those that are genuinely new and relevant.'
            '</div>'
        ) + body

    # Routing rules:
    #   Review emails  -> review list only, no CC.
    #   Routing OFF    -> GROUP_RECIPIENTS only, no CC (project/testing phase).
    #   Routing ON     -> TO the subsidiary's own list, CC Group Internal Audit always.
    if review_mode:
        to_list, cc_list = CONFIG["review_recipients"], ""
    elif CONFIG["subsidiary_routing"]:
        key = os.environ.get("REGULATOR", "").strip().lower()
        to_list = SUBSIDIARY_MAILBOXES.get(key, "") or CONFIG["recipients"]
        cc_list = CONFIG["group_cc"]
    else:
        to_list, cc_list = CONFIG["recipients"], ""

    payload = {
        "subject": subject,
        "body_html": body,
        "recipients": to_list,
        "cc": cc_list,
    }

    log.info(f"Sending to Power Automate ({'REVIEW' if review_mode else 'group'}) "
             f"| TO: {to_list} | CC: {cc_list or 'none'}")
    resp = requests.post(CONFIG["power_automate_url"], json=payload, timeout=30)
    if resp.status_code in (200, 202):
        log.info(f"Power Automate accepted the request (status {resp.status_code})")
    else:
        log.error(f"Power Automate error {resp.status_code}: {resp.text[:250]}")
        resp.raise_for_status()


# ─────────────────────────────────────────────
#  MAIN
# ─────────────────────────────────────────────

def main():
    key = os.environ.get("REGULATOR", "").strip().lower()
    if key not in REGULATORS:
        log.error(f"Unknown REGULATOR '{key}'. Available: {', '.join(sorted(REGULATORS))}")
        return
    reg = REGULATORS[key]

    log.info("=" * 60)
    log.info(f"Group Monitor: {reg['regulator']} ({reg['country']})"
             + (" [TEST MODE]" if CONFIG["test_mode"] else ""))

    seen = load_seen(reg["state_file"])
    is_first_run = not seen

    all_items = fetch_items(reg)
    if not all_items:
        log.error("No items retrieved from any source. Aborting without changing state.")
        return

    # Silent first run. For regulators whose listing page carries years of
    # archived material with no dates, going live would otherwise produce one
    # enormous batch of historical documents. Record everything currently on
    # the page as seen, email nothing, and alert only on what appears after.
    if is_first_run and reg.get("silent_first_run"):
        log.info(f"SILENT FIRST RUN: recording {len(all_items)} existing item(s) "
                 "as seen. No email will be sent. Future runs will alert only on "
                 "genuinely new publications.")
        for i in all_items:
            seen.add(i["id"])
        save_seen(reg["state_file"], seen)
        log.info(f"{reg['regulator']} monitor finished")
        log.info("=" * 60)
        return

    new_items = [i for i in all_items if i["id"] not in seen]
    log.info(f"Total retrieved: {len(all_items)} | Already seen: {len(seen)} | New: {len(new_items)}")

    # Age filter on EVERY run
    cutoff = CONFIG["days_lookback"]
    recent, aged_out = [], []
    for i in new_items:
        if i["date"] and (datetime.now() - i["date"]).days > cutoff:
            aged_out.append(i)
        else:
            recent.append(i)

    if aged_out:
        log.info(f"Age filter: {len(aged_out)} item(s) older than {cutoff} days, not emailing:")
        for i in aged_out:
            log.info(f"  SKIPPING (dated {i['date_str']}): {i['title'][:65]}")
            seen.add(i["id"])

    # Year filter, for sources with no real dates. Runs on EVERY run, not only
    # the first. Titles with no year are kept, never dropped.
    year_lookback = reg.get("year_lookback")
    if year_lookback is not None:
        min_year = datetime.now().year - year_lookback
        kept, dropped = [], 0
        for i in recent:
            y = year_from_title(i["title"])
            if y is not None and y < min_year:
                log.info(f"  SKIPPING (title year {y}, older than {min_year}): {i['title'][:60]}")
                seen.add(i["id"])
                dropped += 1
            else:
                kept.append(i)
        if dropped:
            log.info(f"Year filter: {dropped} item(s) older than {min_year}, not emailing")
        recent = kept

    if is_first_run:
        log.info(f"First run. Alerting only on items from the last {cutoff} days.")

    if not recent:
        log.info("Nothing new to alert on.")
        save_seen(reg["state_file"], seen)
        return

    if CONFIG["test_mode"]:
        log.info(f"TEST MODE: limiting from {len(recent)} to 3 items")
        recent = recent[:3]

    # Classification
    log.info(f"Classifying {len(recent)} item(s)...")
    relevant = []
    for n, i in enumerate(recent, 1):
        log.info(f"[{n}/{len(recent)}] {i['title'][:70]}")
        if classify_item(i, reg):
            relevant.append(i)
        else:
            seen.add(i["id"])

    log.info(f"Classification: {len(relevant)} relevant of {len(recent)}")
    if not relevant:
        log.info("Nothing relevant to send.")
        for i in recent:
            seen.add(i["id"])
        save_seen(reg["state_file"], seen)
        return

    # Bulk safeguard
    review_mode = len(relevant) > CONFIG["bulk_threshold"]
    if review_mode:
        log.info(f"BULK BATCH DETECTED: {len(relevant)} relevant items in one run "
                 f"(threshold {CONFIG['bulk_threshold']}). Routing to review.")

    # Analysis
    log.info(f"Processing {len(relevant)} item(s)...")
    for n, i in enumerate(relevant, 1):
        log.info(f"[{n}/{len(relevant)}] {i['title'][:70]}")
        i["ai"] = analyse(i, get_content(i, reg), reg)

    try:
        send(relevant, reg, review_mode=review_mode)
        for i in recent:
            seen.add(i["id"])
        save_seen(reg["state_file"], seen)
    except Exception as e:
        log.error(f"Send failed: {e}")
        raise

    log.info(f"{reg['regulator']} monitor finished")
    log.info("=" * 60)


if __name__ == "__main__":
    main()