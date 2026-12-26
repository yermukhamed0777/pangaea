# Multilingual review labeling protocol

Use reviews only when permission covers both analysis and the planned sharing of results. Keep the source export local. Start with English, Russian, and Kazakh where licensed examples are available, and leave missing language groups unmeasured. Replace identifiers with local IDs and keep only the fields needed for adjudication.

## Sampling and labels

- Assign a product group ID before splitting data. Keep reviews from any one product group in the same split so related phrases cannot leak from calibration into the holdout.
- Sample suspected pairs and comparison pairs without showing reviewers the engine score. Include same-product vocabulary, short generic praise, translations, and likely repeated text. Include random pairs so samples are not drawn exclusively from the current detector.
- Label each pair `duplicate`, `legitimate_recurrence`, `distinct`, or `uncertain`. A repeated technical term, brand name, or ordinary short phrase is insufficient evidence for `duplicate`. Evaluate translated copies separately from same-language copies.
- Use two independent labels per pair. Record disagreements and the adjudicated criteria. Exclude `uncertain` from precision and recall denominators and report how many pairs were excluded.

## Record template

```csv
pair_id,product_group_id,language_a,language_b,sampling_stratum,reviewer_a,reviewer_b,final_label,rationale_code,split
```

Freeze the holdout and label version before any scorer change. Report false positives among legitimate recurrences, precision and recall on adjudicated pairs, denominator per language and stratum, and coverage limitations. Report runtime and cancellation behavior as separate checks. The synthetic CI suite remains the regression gate. No licensed review export or user evaluation is included here.
