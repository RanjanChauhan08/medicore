# INC-5 — Lab result entered against the wrong patient (simulated)

**Severity:** SEV1 (clinical safety) · **Status:** prevented, verified · **Evidence:** `evidence/runs/incident-drill.json` (E), `clinical.test.ts`, e2e `journeys.spec.ts`

## Scenario
Two potassium specimens processed at once; the technician typed the MRN from the other tube's label.

## Detection & containment
The API refused the result (`422 SPECIMEN_MISMATCH`, "The result was NOT saved") because the MRN did not match the
order's patient; an audit event `lab.specimen_mismatch` (recording only whether accession/MRN matched) was written
outside the failed transaction, so the near miss is visible to the lab lead.

## Impact
None: `SELECT count(*) FROM lab_results WHERE lab_order_id = …` = 0. No doctor or patient saw a wrong value.

## Defence in depth
1. Result entry requires **both** the accession number and the MRN from the label (UI and API).
2. `lab_results (lab_order_id, patient_id)` → `lab_orders (id, patient_id)` composite FK: even a direct database
   write cannot attach a result to another patient (`23503`, tested).
3. Results are immutable; a correction is a new version with a reason that sends the order back for verification
   (doctor notified, history kept).
4. Patients see only verified results, so an error caught at verification never reaches them.

## If one ever slips through
Amend with the correct value (reason required), notify the ordering doctor and the clinical safety lead, review the
access log for who viewed the wrong value, follow `incident-response.md` (SEV1).
