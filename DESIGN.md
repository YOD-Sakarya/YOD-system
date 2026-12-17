# Union workspace

Arabic-first working environment for the Yemeni Students Union in Sakarya.
Primary tasks: find a committee document, review a proposal, and take part in a vote.

## Visual direction

Follows the YÖDT (Yemeni Students Union in Turkey) brand guide, Sakarya branch.
Colours, used 60-30-10: neutral surfaces (white #ffffff, canvas #f8f7f7, guide grey
#e3e3e3) for 60 %, warm black #20181a for text and details for 30 %, brand red
#be151b for actions and highlights for 10 %. Maroon #68191d (deep #4e1215) is kept
for large brand areas: the sign-in panel and the vote card. Approval green #23735c
and the amber status colours keep their meaning. Every grey has the black's faint
warmth; no cool slate.
Type: the guide's typeface is GE SS Two, a paid Boutros font. Until the union buys a
web licence, Tajawal (OFL, self-hosted through @fontsource/tajawal) stands in; the
swap is the `--font` token in src/styles/base.css. No negative letter-spacing on
Arabic. Strong heading weights, tabular numerals, quiet body text.
Brand details: page titles sit under a short red bar; maroon areas carry the
BrandPattern (the logo's book with its ribbon, vertical bars, a diamond, one shade
darker than the maroon) and end with a thin red rule. The Sakarya branch logo is
used as supplied (never redrawn, recoloured or squashed), sized by height.
Right-aligned content; the right sidebar anchors the workspace. The top bar
contains search and identity. A compact overview leads into a document table and
an upcoming-events rail.

```
| identity and search                         | union identity |
| overview and primary action                 | navigation     |
| activity counts                             | committees     |
| document table              | event agenda  |                |
```

The committee structure, three-role review progress, Arabic dates, and voting
outcomes carry the identity. Avoid unrelated stock illustrations, decorative
charts, inflated sample metrics, and uniform cards for every piece of content.
Use a document table for scanability and a compact agenda for dates. The red
accent belongs to navigation and primary actions rather than large gradients.

## Review before implementation

A generic dashboard of four charts would hide the union's actual work. Replace
it with a document ledger, a visible review queue, and active ballot summaries.
Keep real data separate from a clearly marked, read-only design preview.
Support mobile navigation, visible focus, dialog keyboard interaction, reduced
motion, empty states, and actionable errors.

Brand naming: YOD abbreviates the Turkish Yemenli Öğrencileri Derneği. Do not transliterate it as an Arabic word; use مساحة الاتحاد in the Arabic interface.
