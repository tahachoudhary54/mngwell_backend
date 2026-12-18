export function formatHumanDate(input) {
  if (!input) return null;
  const raw = String(input).trim();
  if (!raw) return null;

  if (/^\d{1,2}\s+[A-Za-z]+\s+\d{4}$/.test(raw)) {
    const parsed = new Date(raw);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed.toLocaleDateString("en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      });
    }
    return raw;
  }

  const isoPrefix = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const dateObj = isoPrefix
    ? new Date(`${isoPrefix[1]}-${isoPrefix[2]}-${isoPrefix[3]}T00:00:00Z`)
    : new Date(raw);
  if (Number.isNaN(dateObj.getTime())) return null;

  return dateObj.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

function getDaysUntilExpiry(expiryDate) {
  if (!expiryDate || !/^\d{4}-\d{2}-\d{2}/.test(String(expiryDate))) return null;
  const exp = new Date(`${String(expiryDate).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(exp.getTime())) return null;
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((exp.getTime() - todayUtc) / (24 * 60 * 60 * 1000));
}

function calculateAgeFromDob(dobInput) {
  if (!dobInput) return null;
  const raw = String(dobInput).trim();
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const dob = iso
    ? new Date(`${iso[1]}-${iso[2]}-${iso[3]}T00:00:00Z`)
    : new Date(raw);
  if (Number.isNaN(dob.getTime())) return null;
  const now = new Date();
  let age = now.getUTCFullYear() - dob.getUTCFullYear();
  const m = now.getUTCMonth() - dob.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < dob.getUTCDate())) age -= 1;
  return age >= 0 && age <= 120 ? age : null;
}

const DEFAULT_MNGWELL_ACTIONS = [
  "Upload the renewed or updated document PDF/scan to your MngWell vault.",
  "Confirm the extracted expiry date and update your MngWell reminder schedule.",
  "Move the previous expired or superseded document to Archive.",
];

export const VERIFIED_RENEWAL_CATALOG = [
  {
    id: "driving-licence",
    title: "Driving Licence Renewal (India)",
    category: "Driving Licence",
    authority: "Parivahan Sewa, Ministry of Road Transport & Highways",
    officialUrl: "https://parivahan.gov.in/",
    additionalSources: [
      { label: "Sarathi Parivahan Services", url: "https://sarathi.parivahan.gov.in/" },
    ],
    jurisdiction: "India (Central MoRTH / State RTO rules apply)",
    lastVerifiedAt: "2026-12-10",
    requiredDocuments: [
      { label: "Existing Driving Licence (original/number)", mandatory: true },
      { label: "Completed application in Form 2 via Parivahan Sewa (Sarathi)", mandatory: true },
      {
        label: "Form 1 (Self-declaration of physical fitness)",
        mandatory: false,
        condition: "Applicable for non-transport licences where Form 1A is not triggered",
      },
      {
        label: "Form 1A (Medical Certificate issued by a registered medical practitioner)",
        mandatory: false,
        condition: "Mandatory if applicant is aged 40+ years or holds/renews a transport class licence",
      },
      {
        label: "Address proof, passport-size photo, or signature upload",
        mandatory: false,
        condition: "Required only if address/biometric update or state RTO verification applies",
      },
    ],
    governmentSteps: [
      {
        text: "Confirm your licence expiry date, licence class (non-transport vs transport), and state RTO rules on Parivahan Sewa.",
        mandatory: true,
      },
      {
        text: "Complete Form 2 (Application for Renewal of Driving Licence) online under Sarathi Parivahan -> Driving Licence Services.",
        mandatory: true,
      },
      {
        text: "Attach Form 1 (fitness self-declaration) or Form 1A (medical certificate) depending on your age and licence class.",
        mandatory: true,
        condition: "Form 1A applies if aged 40+ or for transport classes; Form 1 applies otherwise.",
      },
      {
        text: "Pay the prescribed renewal fee (plus applicable late renewal fee if past the grace window).",
        mandatory: true,
      },
      {
        text: "Book and attend an RTO slot for biometric verification or a driving competence re-test if required by your expiry duration or state RTO.",
        mandatory: false,
        condition: "Required when contactless eKYC is unavailable or if the licence has been expired beyond the statutory grace period.",
      },
    ],
    conditionalRequirements: [
      "Medical certification (Form 1A) is NOT mandatory for everyone—it applies when the applicant is 40 years or older, or is renewing a transport vehicle licence.",
      "Timing & late renewal conditions: Renewal can normally be initiated up to 1 year before or within 1 year after expiry under the Motor Vehicles Act; late fees apply after the grace window, and prolonged expiry beyond statutory limits may require a driving competence re-test (state RTO rules apply).",
      "Prescribed fees and contactless eKYC availability vary by state/UT RTO.",
    ],
    mngwellActions: [
      "Upload the renewed Driving Licence to your MngWell vault.",
      "Verify the new expiry date so MngWell reminders update accurately.",
      "Archive the previous expired Driving Licence copy.",
    ],
  },
  {
    id: "passport",
    title: "Re-issue of Passport (India)",
    category: "Passport",
    authority: "Passport Seva, Ministry of External Affairs",
    officialUrl: "https://www.passportindia.gov.in/",
    additionalSources: [],
    jurisdiction: "India (Central / Ministry of External Affairs)",
    lastVerifiedAt: "2026-12-10",
    requiredDocuments: [
      {
        label: "Existing passport in original along with self-attested copies of first and last pages",
        mandatory: true,
      },
      {
        label: "Proof of current residential address (e.g., Aadhaar, utility bill, bank passbook)",
        mandatory: false,
        condition: "Required if your present address differs from the existing passport or as requested on the Passport Seva document advisor",
      },
      {
        label: "Supporting proof specific to the reason for re-issue (e.g., FIR/lost declaration and Annexure 'F' for lost/damaged passport, gazette/court proof for name change, or NOC for government service)",
        mandatory: false,
        condition: "Required only when re-issuing due to loss, damage, or change in personal particulars",
      },
    ],
    governmentSteps: [
      {
        text: "Determine your reason for Re-issue of Passport (validity due/expired, exhausted pages, lost/damaged, or change in particulars) and choose Normal or Tatkaal processing.",
        mandatory: true,
      },
      {
        text: "Register or sign in on the official Passport Seva portal and submit the online Re-issue of Passport application form.",
        mandatory: true,
      },
      {
        text: "Pay the prescribed Normal or Tatkaal application fee online and book an appointment at a Passport Seva Kendra (PSK / POPSK).",
        mandatory: true,
      },
      {
        text: "Visit the PSK/POPSK in person with all original documents for biometric capture and original document verification.",
        mandatory: true,
      },
      {
        text: "Complete police verification if required for your re-issue category or Tatkaal/address change status.",
        mandatory: false,
        condition: "Depending on case history and address change, verification may be skipped, post-issuance, or pre-issuance.",
      },
    ],
    conditionalRequirements: [
      "Normal vs Tatkaal application: Tatkaal provides faster processing for an additional prescribed fee, requires extra identity/verification eligibility checks, and is restricted for certain re-issue categories (such as certain major name changes or complex lost-passport cases).",
      "Address proof is conditional on whether your residential address has changed or requires fresh verification.",
      "Document requirements depend strictly on the reason for re-issue; check Passport Seva's official Document Advisor before your appointment.",
    ],
    mngwellActions: [
      "Upload the newly issued passport copy to MngWell once received.",
      "Update your passport number and new expiry date for future reminders.",
      "Archive the cancelled/previous passport copy in MngWell.",
    ],
  },
  {
    id: "vehicle-insurance",
    title: "Vehicle Insurance Renewal (India)",
    category: "Vehicle Insurance",
    authority: "IRDAI / Your Licensed Motor Insurer",
    officialUrl: "https://irdai.gov.in/",
    additionalSources: [
      { label: "Parivahan Vahan Portal (RC & Policy Sync)", url: "https://vahan.parivahan.gov.in/" },
    ],
    jurisdiction: "India (IRDAI regulations / Insurer-specific procedures)",
    lastVerifiedAt: "2026-12-10",
    requiredDocuments: [
      { label: "Vehicle Registration Certificate (RC) details", mandatory: true },
      { label: "Previous motor insurance policy number and insurer details", mandatory: true },
      {
        label: "Vehicle inspection photos/video report",
        mandatory: false,
        condition: "Required by insurers if the previous policy has already expired/lapsed before renewal",
      },
      {
        label: "Valid PUC certificate details",
        mandatory: false,
        condition: "Separate legal compliance (PUC is renewed independently; insurers may verify compliance at renewal)",
      },
    ],
    governmentSteps: [
      {
        text: "Review your existing policy coverage (Third-Party liability vs Comprehensive/Own-Damage, IDV, and add-ons).",
        mandatory: true,
      },
      {
        text: "Check your No-Claim Bonus (NCB) eligibility based on whether claims were filed in the prior policy term.",
        mandatory: true,
        condition: "NCB applies to Own-Damage/Comprehensive renewals and lapses if not renewed within 90 days after policy expiry.",
      },
      {
        text: "Compare renewal quotes and coverage options from your existing or other IRDAI-licensed insurers.",
        mandatory: false,
      },
      {
        text: "Complete your insurer's renewal form, KYC verification (if due), and pay the renewal premium before expiry to obtain the updated policy.",
        mandatory: true,
      },
    ],
    conditionalRequirements: [
      "Vehicle Insurance renewal and PUC Certificate renewal are separate processes—do not wait for one to renew the other.",
      "Third-Party liability cover is legally mandatory in India; Own-Damage cover and add-ons (Zero Depreciation, Engine Protect, Roadside Assistance) are optional.",
      "If the policy has already lapsed, the insurer typically requires a pre-renewal vehicle inspection.",
    ],
    mngwellActions: [
      "Save the renewed motor insurance policy PDF in MngWell.",
      "Update the new policy number and expiry date to keep reminders accurate.",
      "Archive the expired insurance policy copy.",
    ],
  },
  {
    id: "puc-renewal",
    title: "PUC Certificate Renewal (India)",
    category: "PUC Certificate",
    authority: "Parivahan Vahan / State Transport Department Authorised PUC Centres",
    officialUrl: "https://vahan.parivahan.gov.in/",
    additionalSources: [
      { label: "Parivahan PUCC Portal", url: "https://puc.parivahan.gov.in/" },
    ],
    jurisdiction: "India (Central MoRTH / State Transport norms apply)",
    lastVerifiedAt: "2026-12-10",
    requiredDocuments: [
      { label: "Vehicle Registration Certificate (RC) number / chassis details", mandatory: true },
      {
        label: "Previous PUC certificate (if available)",
        mandatory: false,
        condition: "Helpful for checking prior expiry and emission norm details",
      },
    ],
    governmentSteps: [
      {
        text: "Check your existing PUC certificate expiry date.",
        mandatory: true,
      },
      {
        text: "Check the applicable PUC validity period based on your vehicle category (2/3/4-wheeler or transport) and emission standard (e.g., BS-IV vs BS-VI norms).",
        mandatory: true,
      },
      {
        text: "Visit a government-authorised PUC testing centre with your vehicle.",
        mandatory: true,
      },
      {
        text: "Complete the exhaust emissions test and pay the prescribed state testing fee.",
        mandatory: true,
      },
      {
        text: "Obtain the updated PUC certificate (printed copy and Vahan-synced digital record).",
        mandatory: true,
      },
    ],
    conditionalRequirements: [
      "PUC validity differs by vehicle age and emission standard (for example, BS-IV/BS-VI vehicles often carry longer validity than older emission standards under MoRTH/state rules).",
      "PUC Certificate renewal is an independent physical emissions test at an authorised centre, separate from Motor Insurance renewal.",
      "Prescribed PUC test fees vary by state and fuel/vehicle type.",
    ],
    mngwellActions: [
      "Upload or enter the updated PUC certificate in MngWell.",
      "Set your next PUC expiry reminder (often shorter than annual insurance).",
      "Archive the expired PUC certificate.",
    ],
  },
  {
    id: "vehicle-rc",
    title: "Vehicle Registration Certificate (RC) Renewal (India)",
    category: "Vehicle RC",
    authority: "Parivahan Vahan / State RTO, MoRTH",
    officialUrl: "https://vahan.parivahan.gov.in/",
    additionalSources: [],
    jurisdiction: "India (Central MoRTH / State & NCR age rules apply)",
    lastVerifiedAt: "2026-12-10",
    requiredDocuments: [
      { label: "Original Registration Certificate (RC)", mandatory: true },
      { label: "Application Form 25 for Renewal of Certificate of Registration", mandatory: true },
      { label: "Valid Motor Insurance policy and valid PUC certificate", mandatory: true },
      {
        label: "Fitness certificate / RTO inspection approval",
        mandatory: true,
        condition: "Physical vehicle inspection is required; note vehicle age restrictions in regions such as Delhi-NCR",
      },
    ],
    governmentSteps: [
      {
        text: "Verify your RC expiry date and whether your state/region allows renewal (for example, 10-year diesel / 15-year petrol restrictions in NCR).",
        mandatory: true,
      },
      {
        text: "Submit Form 25 online via Parivahan Vahan -> Vehicle Related Services and pay the applicable renewal fee and state green tax.",
        mandatory: true,
      },
      {
        text: "Present the vehicle at the RTO/authorised automated testing station for mandatory physical fitness inspection.",
        mandatory: true,
      },
      {
        text: "Collect the renewed RC once RTO verification is approved.",
        mandatory: true,
      },
    ],
    conditionalRequirements: [
      "Eligibility for private vehicle RC renewal after 15 years depends strictly on state/NCR NGT and transport rules.",
      "Both valid motor insurance and valid PUC must be active at the time of RC renewal.",
    ],
    mngwellActions: [
      "Upload the renewed RC copy to MngWell.",
      "Update the new RC validity date for long-term tracking.",
      "Archive the previous RC document.",
    ],
  },
  {
    id: "health-insurance",
    title: "Health Insurance Renewal (India)",
    category: "Health Insurance",
    authority: "IRDAI / Your Health Insurer",
    officialUrl: "https://irdai.gov.in/",
    additionalSources: [],
    jurisdiction: "India (IRDAI Policyholder Guidelines / Insurer-specific)",
    lastVerifiedAt: "2026-12-10",
    requiredDocuments: [
      { label: "Existing Health Insurance policy number", mandatory: true },
      {
        label: "Updated KYC / member health declarations",
        mandatory: false,
        condition: "Required only if porting, increasing sum insured, or renewing after the grace period",
      },
    ],
    governmentSteps: [
      {
        text: "Review existing policy coverage, covered family members, waiting periods completed, and cumulative bonus.",
        mandatory: true,
      },
      {
        text: "Check whether you want to continue the same sum insured, port under IRDAI portability rules (at least 45 days before expiry), or add riders.",
        mandatory: false,
      },
      {
        text: "Pay the renewal premium through your insurer before the expiry date (or within the policy's grace period) to preserve continuity benefits.",
        mandatory: true,
      },
    ],
    conditionalRequirements: [
      "Claims/continuity credit (waiting-period waivers) are preserved only if renewed on time or within the insurer's grace period.",
      "Porting to a different insurer or increasing sum insured may trigger fresh underwriting or medical review for the enhanced portion.",
    ],
    mngwellActions: [
      "Upload the renewed Health Insurance policy schedule to MngWell.",
      "Update the next annual due date in your MngWell reminders.",
      "Archive last year's policy schedule.",
    ],
  },
  {
    id: "life-insurance",
    title: "Life Insurance Renewal / Revival (India)",
    category: "Life Insurance",
    authority: "IRDAI / Your Life Insurer",
    officialUrl: "https://irdai.gov.in/",
    additionalSources: [],
    jurisdiction: "India (IRDAI / Insurer-specific terms)",
    lastVerifiedAt: "2026-12-10",
    requiredDocuments: [
      { label: "Life Insurance policy number and policyholder identity details", mandatory: true },
      {
        label: "Declaration of Good Health / medical check-up reports",
        mandatory: false,
        condition: "Required only when reviving a lapsed policy past the grace period",
      },
    ],
    governmentSteps: [
      {
        text: "Check your premium due date, policy status (active, grace period, or lapsed), and nominee details.",
        mandatory: true,
      },
      {
        text: "Pay the renewal premium via your insurer's official portal or authorised payment channel before the grace period ends.",
        mandatory: true,
      },
      {
        text: "If the policy has lapsed, follow your insurer's revival procedure (overdue premiums with interest and health declaration if required).",
        mandatory: false,
        condition: "Applies only to lapsed policies.",
      },
    ],
    conditionalRequirements: [
      "Grace periods typically depend on your premium payment mode (e.g., monthly vs annual); verify exact terms with your insurer.",
      "Medical underwriting/health declarations apply only on revival after lapse, not routine on-time premium payment.",
    ],
    mngwellActions: [
      "Save the official premium payment receipt or revival endorsement in MngWell.",
      "Update the next premium due date reminder.",
    ],
  },
  {
    id: "aadhaar-update",
    title: "Aadhaar Address / Detail Update (India)",
    category: "Aadhaar Card",
    authority: "UIDAI (Unique Identification Authority of India)",
    officialUrl: "https://myaadhaar.uidai.gov.in/",
    additionalSources: [
      { label: "UIDAI Official Portal", url: "https://uidai.gov.in/" },
      { label: "UIDAI Enrolment & Update FAQ", url: "https://uidai.gov.in/en/contact-support/have-any-question/1014-faqs/enrolment-and-update/aadhaar-update.html" },
    ],
    jurisdiction: "India (Central / UIDAI)",
    lastVerifiedAt: "2026-12-18",
    nameUpdateReference: {
      lastVerifiedAt: "2026-12-16",
      feeVerifiedText:
        "Demographic update (including name) performed separately at an authorized Aadhaar Enrolment Centre / Aadhaar Seva Kendra: ₹75. Biometric update performed separately: generally ₹125 (subject to applicable exemptions such as free mandatory child biometric updates at ages 5–7 and 15–17). Demographic update performed together with a biometric update: free under the current UIDAI fee schedule.",
      updateLimitText:
        "UIDAI permits a name update up to twice in a lifetime under normal rules. If a third update is needed after exhausting the limit, contact UIDAI helpline 1947 and request exception handling through your UIDAI Regional Office with your EID and supporting documents.",
      facts: {
        firstOrFullName: "UIDAI lists a Gazette notification as Proof of Identity for a change in first name or full name. UIDAI's current FAQ also asks for an old Proof of Identity showing the name currently on Aadhaar; the Gazette address should match the Aadhaar address.",
        minorCorrection: "Minor spelling or other name corrections are distinct from first-name/full-name changes. The Gazette rule should not be generalized to every correction; the accepted supporting document and handling depend on the exact correction and UIDAI's current rules.",
        exceptionCases: "For exception cases of name change, UIDAI's 2024 amendment lists a Gazette notification of the new name together with supporting Proof of Identity for the old name with photograph for first/full-name change, or a Divorce Decree, Adoption Certificate, or Marriage Certificate as applicable.",
        limitExceeded: "UIDAI's current FAQ states that name can ordinarily be updated twice. If an update request is rejected because the limit is exceeded, it directs the resident to contact UIDAI at 1947 and request exception processing through the Regional Office using the EID and applicable supporting documents. This is an exception review, not an automatic approval.",
        approval: "Submitting a Gazette notification or any supporting information does not guarantee an Aadhaar update. UIDAI verifies and validates the request before accepting or rejecting it.",
        unavailable: "The reference data does not establish the applicant's eligibility or confirm case-specific forms, fees, appointments, biometric requirements, or processing time. Verify these details with UIDAI before applying.",
      },
      sources: [
        { label: "myAadhaar Official Portal (Appointments, Tracking & e-Aadhaar)", url: "https://myaadhaar.uidai.gov.in/" },
        { label: "UIDAI Enrolment & Update FAQ", url: "https://uidai.gov.in/hi/enrolment-and-update" },
        { label: "UIDAI List of Acceptable Documents", url: "https://uidai.gov.in/images/commdoc/List_of_Supporting_Document_for_Aadhaar_Enrolment_and_Update.pdf" },
        { label: "Aadhaar Enrolment and Update Amendment Regulations, 2024", url: "https://uidai.gov.in/images/The_Aadhaar_Enrolment_and_Update_Amendment_Regulations_2024_published_on_16_1_2024.pdf" },
        { label: "eGazette of India — Department of Publication", url: "https://egazette.gov.in/" },
      ],
    },
    requiredDocuments: [
      { label: "Original Proof of Identity (PoI) containing your photograph and corrected/new name from UIDAI's current List of Acceptable Documents", mandatory: true },
      {
        label: "Supporting relationship/event proof (such as a Marriage Certificate or Divorce Decree)",
        mandatory: false,
        condition: "Applies only in specific marriage/divorce cases where listed; not universally mandatory for every surname change",
      },
      {
        label: "Government Gazette Notification (with address matching Aadhaar) + old Proof of Identity with photograph showing the previous Aadhaar name",
        mandatory: false,
        condition: "Applicable for first-name/full-name changes and exception-limit cases under UIDAI regulations; not required for minor spelling corrections",
      },
    ],
    governmentSteps: [
      {
        text: "Confirm update channel: UIDAI's myAadhaar online demographic update covers Address updates and PoI/PoA document re-uploads, while Name changes/corrections must be submitted in person at an authorized Aadhaar Enrolment Centre / Aadhaar Seva Kendra (booking an appointment online only reserves a slot—it does not submit the name update).",
        mandatory: true,
      },
      {
        text: "Prepare original accepted documents based on the update type (standard PoI for minor spelling/surname corrections, Marriage Certificate/Divorce Decree only where applicable, or Gazette Notification + old-name photo PoI for first-name/full-name changes or post-limit exceptions).",
        mandatory: true,
      },
      {
        text: "Visit the Aadhaar Enrolment Centre / Aadhaar Seva Kendra with original documents for scanning, operator entry, and biometric/OTP verification.",
        mandatory: true,
      },
      {
        text: "Pay the prescribed fee (₹75 for a demographic update performed separately; free if performed together with a biometric update under the current fee schedule) and collect the acknowledgement slip carrying your URN / EID.",
        mandatory: true,
      },
      {
        text: "Processing times vary depending on UIDAI verification; track live status with your acknowledgement number on myaadhaar.uidai.gov.in and download the updated e-Aadhaar PDF once approved.",
        mandatory: true,
      },
    ],
    conditionalRequirements: [
      "Aadhaar name updates are permitted up to 2 times in a lifetime; further updates require UIDAI Regional Office exception review (call 1947 with EID).",
      "Submitting supporting documents does not guarantee approval or a fixed turnaround time; UIDAI validates every request independently.",
    ],
    mngwellActions: [
      "Upload the updated e-Aadhaar PDF to MngWell once received.",
      "Review extracted fields in MngWell to confirm previous name or address mismatch alerts clear.",
      "Archive the older Aadhaar copy.",
    ],
  },
  {
    id: "pan",
    title: "PAN Card Correction / Reprint (India)",
    category: "PAN Card",
    authority: "Income Tax Department / Protean (NSDL) / UTIITSL",
    officialUrl: "https://www.incometax.gov.in/",
    additionalSources: [],
    jurisdiction: "India (Central / Income Tax Department)",
    lastVerifiedAt: "2026-12-10",
    requiredDocuments: [
      { label: "Existing PAN number or PAN copy", mandatory: true },
      {
        label: "Proof of Identity, Address, and/or DOB supporting the corrected field (e.g., Aadhaar, Passport)",
        mandatory: false,
        condition: "Required for corrections; not required if requesting only a simple e-PAN/physical reprint without changes",
      },
    ],
    governmentSteps: [
      {
        text: "Note that a PAN does not expire; decide whether you need a data correction or only a card reprint.",
        mandatory: true,
      },
      {
        text: "Submit a PAN Change/Correction or Reprint request through the official Protean (NSDL) or UTIITSL portal.",
        mandatory: true,
      },
      {
        text: "Verify via Aadhaar eKYC/e-Sign or upload supporting proofs and pay the prescribed processing fee.",
        mandatory: true,
      },
    ],
    conditionalRequirements: [
      "PAN cards do not have an expiry date; updates are needed only when personal details change or a physical replacement is required.",
      "Major name changes may require Gazette notification or marriage certificate proof in addition to standard ID proof.",
    ],
    mngwellActions: [
      "Upload the updated PAN / e-PAN copy to MngWell.",
      "Confirm extracted full name matches your Aadhaar and Passport in MngWell.",
      "Archive any outdated PAN scan.",
    ],
  },
  {
    id: "educational-certificate",
    title: "Educational Certificate Duplicate / Verification",
    category: "Educational Certificate",
    authority: "Issuing School/University Board / DigiLocker NAD",
    officialUrl: "https://www.digilocker.gov.in/",
    additionalSources: [],
    jurisdiction: "Country & Issuing Board / University Specific",
    lastVerifiedAt: "2026-12-10",
    requiredDocuments: [
      { label: "Roll/Registration number, institution name, and year of passing", mandatory: true },
      { label: "Government photo ID proof", mandatory: true },
      {
        label: "Affidavit / police FIR / Gazette proof",
        mandatory: false,
        condition: "Required for lost duplicate requests or official name corrections depending on board rules",
      },
    ],
    governmentSteps: [
      {
        text: "Check whether an official verified digital copy is already available on DigiLocker (NAD) or your board portal.",
        mandatory: false,
      },
      {
        text: "Submit a duplicate, correction, or verification application directly through the issuing board or university examination branch.",
        mandatory: true,
      },
      {
        text: "Pay the board/university fee and submit supporting affidavits or school records if requested.",
        mandatory: true,
      },
    ],
    conditionalRequirements: [
      "Educational degrees and marksheets generally do not expire; procedures vary significantly by board (CBSE, ICSE, State Boards) or university and country.",
    ],
    mngwellActions: [
      "Upload the verified or duplicate certificate to MngWell.",
      "Archive damaged or superseded copies.",
    ],
  },
  {
    id: "property-document",
    title: "Property Records / Mutation / Rectification Guidance (India)",
    category: "Property Document",
    authority: "State Revenue / Stamps & Registration Department (IGRS / SRO)",
    officialUrl: "https://igrsup.gov.in/",
    additionalSources: [],
    jurisdiction: "India (State / Municipal Property Jurisdiction Applies)",
    lastVerifiedAt: "2026-12-10",
    requiredDocuments: [
      { label: "Registered Sale Deed / Title Deed copy", mandatory: true },
      { label: "Owner KYC (Identity proof and PAN)", mandatory: true },
      {
        label: "Latest property tax receipt or executed Rectification Deed",
        mandatory: false,
        condition: "Required depending on whether you are requesting mutation, an Encumbrance Certificate (EC), or deed rectification",
      },
    ],
    governmentSteps: [
      {
        text: "Confirm the state and municipal/revenue portal governing the property's location.",
        mandatory: true,
      },
      {
        text: "Apply online via the state IGRS/revenue portal or at the Sub-Registrar Office (SRO) for certified copies, EC, mutation, or rectification registration.",
        mandatory: true,
      },
      {
        text: "Pay the applicable state stamp duty/registration or search fee and complete biometric execution if executing a Rectification Deed.",
        mandatory: false,
        condition: "Biometric execution by original parties applies only to registered deed amendments.",
      },
    ],
    conditionalRequirements: [
      "Property registration rules, stamp duty, and online portals vary strictly by state.",
      "Registered deeds do not expire, though leases/agreements have fixed validity dates requiring renewal.",
    ],
    mngwellActions: [
      "Upload the updated deed, lease renewal, or latest tax/EC receipt to MngWell.",
      "Set a reminder if your document is a time-bound lease or rental agreement.",
    ],
  },
  {
    id: "appliance-warranty",
    title: "Appliance Warranty / Extended AMC Renewal",
    category: "Warranty",
    authority: "Appliance Manufacturer / Authorised Service Provider",
    officialUrl: "https://services.india.gov.in/",
    additionalSources: [],
    jurisdiction: "Brand & Country Terms Specific",
    lastVerifiedAt: "2026-12-10",
    requiredDocuments: [
      { label: "Original purchase tax invoice / GST bill", mandatory: true },
      { label: "Appliance serial number and existing warranty card/certificate", mandatory: true },
      {
        label: "Brand technician inspection report",
        mandatory: false,
        condition: "Required by some brands when buying an AMC/extended plan after the base warranty window",
      },
    ],
    governmentSteps: [
      {
        text: "Check the expiry date of your base manufacturer warranty and manufacturer AMC/extended-warranty eligibility terms.",
        mandatory: true,
      },
      {
        text: "Contact the brand's official portal or authorised service centre before expiry to purchase an extended warranty or Annual Maintenance Contract (AMC).",
        mandatory: true,
      },
      {
        text: "Verify inclusions (parts covered, visit limits) and obtain the official AMC/extended warranty certificate.",
        mandatory: true,
      },
    ],
    conditionalRequirements: [
      "Manufacturer warranty terms and extended coverage eligibility depend entirely on the brand, appliance category, and whether coverage is already expired.",
    ],
    mngwellActions: [
      "Upload the new extended warranty or AMC certificate in MngWell.",
      "Update the warranty expiry date and reminder schedule.",
      "Archive the expired warranty record.",
    ],
  },
  {
    id: "receipt-invoice",
    title: "Recurring Billing / Subscription Invoice Management",
    category: "Receipt / Invoice",
    authority: "Issuing Vendor / Merchant / Service Provider",
    officialUrl: "https://www.gst.gov.in/",
    additionalSources: [],
    jurisdiction: "Merchant & Tax Jurisdiction Specific",
    lastVerifiedAt: "2026-12-10",
    requiredDocuments: [
      { label: "Account/subscription ID or order reference number", mandatory: true },
      {
        label: "Buyer GSTIN / updated billing details",
        mandatory: false,
        condition: "Required only for B2B GST tax invoice corrections or additions",
      },
    ],
    governmentSteps: [
      {
        text: "Sign in to the vendor or service provider's official billing portal to review renewal billing dates and download PDF tax invoices.",
        mandatory: true,
      },
      {
        text: "If an invoice has incorrect buyer details or GSTIN, request a revised invoice or credit/debit note from the vendor's billing desk.",
        mandatory: false,
        condition: "Applies only when invoice corrections or duplicate copies are needed.",
      },
    ],
    conditionalRequirements: [
      "GST invoice amendment timelines and duplicate copy procedures depend on merchant billing policies and tax rules.",
    ],
    mngwellActions: [
      "Upload the latest paid invoice or receipt PDF to MngWell for warranty or tax tracking.",
      "Update any recurring renewal date if the invoice represents an annual subscription.",
    ],
  },
];

export function normalizeRenewalGuide(guide) {
  if (!guide) return null;
  const id = String(guide.id || guide.slug || "").trim();
  const catalogMatch =
    VERIFIED_RENEWAL_CATALOG.find(
      (g) => g.id === id || g.title.toLowerCase() === String(guide.title || "").toLowerCase()
    ) || null;

  const rawSteps = Array.isArray(guide.governmentSteps)
    ? guide.governmentSteps
    : Array.isArray(guide.steps)
    ? guide.steps
    : [];

  const catalogDateMs = catalogMatch?.lastVerifiedAt ? Date.parse(catalogMatch.lastVerifiedAt) : 0;
  const guideDateRaw = guide.lastVerifiedAt || guide.lastUpdated || null;
  const dbDateMs = guideDateRaw ? Date.parse(guideDateRaw) : 0;
  // Never let stale cached database guides silently override newer official catalog guidance
  const preferCatalog =
    Boolean(catalogMatch) &&
    (!dbDateMs || catalogDateMs > dbDateMs || rawSteps.some((s) => /in mngwell/i.test(String(s?.text || s))));

  const rawDate = preferCatalog
    ? catalogMatch.lastVerifiedAt
    : guideDateRaw || catalogMatch?.lastVerifiedAt || null;
  const formattedDate = formatHumanDate(rawDate);

  const dbStepsCleaned = rawSteps
    .map((step) => {
      const text = typeof step === "string" ? step : String(step?.text || "");
      return {
        text: text.trim(),
        mandatory: typeof step === "object" && step.mandatory === false ? false : true,
        ...(typeof step === "object" && step.condition ? { condition: step.condition } : {}),
      };
    })
    .filter((s) => s.text && !/\b(in|to|from)\s+mngwell\b/i.test(s.text));

  const governmentSteps =
    !preferCatalog && dbStepsCleaned.length > 0
      ? dbStepsCleaned
      : catalogMatch?.governmentSteps || dbStepsCleaned;

  const officialUrl = preferCatalog
    ? catalogMatch.officialUrl
    : guide.officialUrl || guide.officialLinks?.[0]?.url || catalogMatch?.officialUrl || null;

  const requiredDocuments =
    !preferCatalog && Array.isArray(guide.requiredDocuments) && guide.requiredDocuments.length > 0
      ? guide.requiredDocuments.map((d) =>
          typeof d === "string" ? { label: d, mandatory: true } : d
        )
      : catalogMatch?.requiredDocuments || [];

  return {
    ...(typeof guide === "object" ? guide : {}),
    id: id || catalogMatch?.id || "custom-guide",
    slug: guide.slug || id || catalogMatch?.id,
    title: catalogMatch && /vehicle insurance & puc/i.test(String(guide.title || ""))
      ? catalogMatch.title
      : preferCatalog
      ? catalogMatch.title
      : guide.title || catalogMatch?.title,
    category: guide.category || catalogMatch?.category || "Other",
    authority: preferCatalog
      ? catalogMatch.authority
      : guide.authority || catalogMatch?.authority || "Relevant Official Authority",
    officialUrl,
    additionalSources:
      preferCatalog
        ? catalogMatch.additionalSources || []
        : Array.isArray(guide.additionalSources) && guide.additionalSources.length > 0
        ? guide.additionalSources
        : Array.isArray(guide.officialLinks) && guide.officialLinks.length > 1
        ? guide.officialLinks.slice(1)
        : catalogMatch?.additionalSources || [],
    jurisdiction: preferCatalog
      ? catalogMatch.jurisdiction
      : guide.jurisdiction || catalogMatch?.jurisdiction || "Jurisdiction depends on issuing authority",
    lastVerifiedAt: rawDate ? String(rawDate).slice(0, 10) : null,
    lastUpdated: formattedDate || "Not verified",
    steps: governmentSteps.map((s) => s.text),
    governmentSteps,
    requiredDocuments,
    conditionalRequirements:
      !preferCatalog && Array.isArray(guide.conditionalRequirements) && guide.conditionalRequirements.length > 0
        ? guide.conditionalRequirements
        : catalogMatch?.conditionalRequirements || [],
    nameUpdateReference: preferCatalog
      ? catalogMatch.nameUpdateReference || null
      : guide.nameUpdateReference || catalogMatch?.nameUpdateReference || null,
    mngwellActions:
      !preferCatalog && Array.isArray(guide.mngwellActions) && guide.mngwellActions.length > 0
        ? guide.mngwellActions
        : catalogMatch?.mngwellActions || DEFAULT_MNGWELL_ACTIONS,
  };
}

export function getNormalizedRenewalGuides(guides = []) {
  const sourceList = Array.isArray(guides) && guides.length > 0 ? guides : VERIFIED_RENEWAL_CATALOG;
  const normalized = sourceList.map(normalizeRenewalGuide).filter(Boolean);

  // Guarantee Vehicle Insurance and PUC are separate if DB only seeded combined legacy guides
  const existingIds = new Set(normalized.map((g) => g.id));
  for (const baseGuide of VERIFIED_RENEWAL_CATALOG) {
    if (!existingIds.has(baseGuide.id) && (guides === VERIFIED_RENEWAL_CATALOG || baseGuide.id === "puc-renewal" || baseGuide.id === "vehicle-insurance")) {
      normalized.push(normalizeRenewalGuide(baseGuide));
      existingIds.add(baseGuide.id);
    }
  }
  return normalized;
}

export function buildAadhaarNameUpdateGuidance(question, guides = [], topicContext = "") {
  const sourceGuide = getNormalizedRenewalGuides(guides).find((guide) => guide.id === "aadhaar-update") ||
    normalizeRenewalGuide(VERIFIED_RENEWAL_CATALOG.find((guide) => guide.id === "aadhaar-update"));
  const reference = sourceGuide?.nameUpdateReference;
  if (!reference) return null;

  const lower = String(question || "").toLowerCase();
  const combinedTopic = `${question || ""} ${topicContext || ""}`.toLowerCase();
  const isGazetteQuestion = /\bgazette\b/i.test(lower);
  const isAadhaarUpdateProcess =
    /\b(aadhaar|aadhar|uidai)\b/i.test(combinedTopic) &&
    (
      (/\b(name|naam|spelling|typo|surname)\b/i.test(combinedTopic) &&
        /\b(limit|exceed|exceeded|beyond|how\s+many\s+times|twice|correction|correct|typo|spelling|first|full|surname|change|update|cost|fee|fees|charge|charges|price|much|track|status|urn|documents?|required|needed|online|centre|center)\b/i.test(lower)) ||
      /\b(?:update|name\s+update)\s+(?:cost|fee|fees|charge|charges|request|status|limit)\b/i.test(lower) ||
      /\bhow\s+(?:to|do\s+i|can\s+i)\s+track\b.*\bupdate\b/i.test(lower)
    );
  if (!isGazetteQuestion && !isAadhaarUpdateProcess) return null;

  const asksLimit = /\b(limit|exceed|exceeded|beyond|third|more than twice|exception|how\s+many\s+times|kitni\s+baar)\b/i.test(lower);
  const asksFee = /\b(fee|fees|cost|charge|charges|price|how\s+much|rs\.?|rupees|₹|kitna\s+paisa|kharch)\b/i.test(lower);
  const asksTracking = /\b(track|status|urn|srn|eid|acknowledg(?:e)?ment|check\s+.*update)\b/i.test(lower);
  const asksDefinition = /\b(what is|kya|meaning|define|gazette kya cheez)\b/i.test(lower) &&
    !/\b(aadhaar|aadhar|uidai|name change|name update)\b/i.test(lower);
  const asksGuarantee = /\b(guarantee|guaranteed|automatically|pakka)\b/i.test(lower);
  const asksCorrection = /\b(correction|correct|typo|spelling|minor|initials)\b/i.test(lower) &&
    !/\b(full|first)\s+name\b/i.test(lower);
  const asksFirstOrFull = /\b(first|full|complete|entire)\s+name\b/i.test(lower) ||
    /\bchange\s+(?:my\s+)?name\b/i.test(lower);
  const hinglish = /\b(kya|kyu|kyun|hai|ho|se|mein|ka|ki|ke|hota|chahiye|naam|sakta|sakti|pakka|batao|kaise)\b/i.test(lower);

  // Route focused Gazette / guarantee / explicit limit-exceeded questions through the dedicated UIDAI Gazette reference block.
  const isGazetteFocused =
    isGazetteQuestion ||
    asksGuarantee ||
    (/\b(limit|exceed|exceeded|beyond)\b/i.test(lower) && !/\b(how\s+(?:to|can|do\s+i)|steps|fee|cost|track)\b/i.test(lower));

  if (isGazetteFocused) {
    const facts = hinglish ? {
      firstOrFullName: "Haan—UIDAI ki list mein first-name ya full-name change ke liye Gazette notification Proof of Identity ke roop mein accepted hai. UIDAI FAQ purane Aadhaar wale naam ka old Proof of Identity bhi maangta hai; Gazette ka address Aadhaar address se match hona chahiye.",
      minorCorrection: "Chhoti spelling ya doosri name correction, first/full-name change se alag hoti hai. Gazette rule har correction par automatically apply nahi hota; exact supporting document correction ke reason aur UIDAI ki current rules par depend karta hai.",
      exceptionCases: "Exception cases mein UIDAI ki 2024 amendment first/full-name change ke liye naye naam ka Gazette aur purane naam ka photo wala Proof of Identity list karti hai. Situation ke hisaab se Divorce Decree, Adoption Certificate, ya Marriage Certificate bhi listed hain.",
      limitExceeded: "UIDAI FAQ ke mutabik normal case mein naam do baar update ho sakta hai. Limit exceed hone par request reject ho jaaye, toh UIDAI 1947 par contact karke EID aur applicable documents ke saath Regional Office se exception processing maangne ko kehta hai. Approval automatic nahi hota.",
      approval: "Gazette submit karne se Aadhaar update guaranteed nahi hota. UIDAI request ko verify aur validate karke accept ya reject karta hai.",
      unavailable: "Available reference se aapki individual eligibility ya case-specific form, fee, appointment, biometric requirement, ya processing time confirm nahi hota. Apply karne se pehle UIDAI se verify karein.",
    } : reference.facts;

    const blocks = ["### Gazette and Aadhaar name updates"];
    if (asksDefinition) {
      blocks.push(hinglish
        ? "Gazette ek official sarkari publication hota hai jisme government notifications publish hoti hain. Aadhaar ke liye UIDAI first ya full name change mein Gazette notification ko Proof of Identity ke roop mein list karta hai—lekin update approval guaranteed nahi hota."
        : "A Gazette notification is an official government publication. For Aadhaar, UIDAI lists a Gazette notification as Proof of Identity for first-name or full-name changes. It is supporting evidence, not a guarantee that an update will be approved.");
    } else if (asksFirstOrFull) {
      blocks.push(`**${hinglish ? "First ya full name change" : "First-name or full-name change"}:** ${facts.firstOrFullName}`);
    } else if (asksCorrection) {
      blocks.push(`**${hinglish ? "Naam ki correction" : "Name correction"}:** ${facts.minorCorrection}`);
    } else {
      blocks.push(`**Gazette notification:** ${facts.firstOrFullName}`);
      blocks.push(`**${hinglish ? "Naam ki correction" : "Name correction"}:** ${facts.minorCorrection}`);
    }

    if (asksLimit) {
      blocks.push(`**${hinglish ? "Name-update limit exceed hone par" : "If the name-update limit is exceeded"}:** ${facts.limitExceeded}`);
      blocks.push(`**${hinglish ? "Exception documents" : "Exception documents"}:** ${facts.exceptionCases}`);
    } else if (!asksDefinition) {
      blocks.push(`**${hinglish ? "Exception cases" : "Exception cases"}:** ${facts.exceptionCases}`);
    }
    if (asksGuarantee || !asksDefinition) blocks.push(`**Approval:** ${facts.approval}`);
    if (!asksDefinition) blocks.push(facts.unavailable);

    blocks.push(`**Official sources** (checked ${reference.lastVerifiedAt}):\n${reference.sources
      .filter((source) => source.label.startsWith("UIDAI") || source.label.startsWith("Aadhaar") || (asksDefinition && source.label.startsWith("eGazette")))
      .map((source) => `- [${source.label}](${source.url})`)
      .join("\n")}`);
    return {
      answer: blocks.join("\n\n"),
      sources: [],
      requiresDocumentAccess: false,
    };
  }

  // Dedicated concise answers for targeted single-aspect questions (fee / limit / tracking)
  const asksBroadHowTo = /\b(how\s+(?:can|do|to)\s+(?:i\s+)?(?:change|correct|update|fix)|steps|procedure|process|way\s+to)\b/i.test(lower);
  if (asksFee && !asksBroadHowTo) {
    return {
      answer: [
        "**Aadhaar Name Update Fee (UIDAI)**",
        `- **Demographic update (including name) performed separately:** **₹75** at an authorized Aadhaar Enrolment Centre / Aadhaar Seva Kendra.`,
        `- **Biometric update performed separately:** generally **₹125**, subject to applicable exemptions (such as free mandatory child biometric updates at ages 5–7 and 15–17).`,
        `- **Demographic update performed together with a biometric update:** **free** under the current UIDAI fee schedule (no additional demographic fee is charged alongside a biometric update).`,
        `- **Processing:** Processing times vary depending on UIDAI verification; you can track status using the **URN / EID / SRN** printed on your acknowledgement slip.`,
        `**Official source** *(checked 18 December 2026)*\n- [UIDAI Official Portal](https://uidai.gov.in/)\n- [UIDAI Enrolment & Update FAQ](https://uidai.gov.in/en/contact-support/have-any-question/1014-faqs/enrolment-and-update/aadhaar-update.html)\n- [myAadhaar Portal](https://myaadhaar.uidai.gov.in/)`,
      ].join("\n\n"),
      sources: [],
      requiresDocumentAccess: false,
    };
  }

  if (asksLimit && !asksBroadHowTo) {
    return {
      answer: [
        "**Aadhaar Name Update Limit & Exception Process (UIDAI)**",
        `- **Permitted lifetime limit:** Under UIDAI rules, you can normally update your name on Aadhaar a maximum of **twice (2 times)** in a lifetime.`,
        `- **If the limit is exceeded:** Standard updates at a centre are blocked. Contact UIDAI helpline **1947** and request **exception processing** through your **UIDAI Regional Office** using your Enrolment/Update ID (**EID**) and supporting documents (such as a Government Gazette Notification of the new name together with an old Proof of Identity bearing your photo and previous Aadhaar name, or a Marriage Certificate / Divorce Decree / Adoption Certificate as applicable).`,
        `- **Approval & timeline:** Exception handling is reviewed case-by-case by UIDAI and is not an automatic approval; processing times vary and status can be tracked with your acknowledgement number.`,
        `**Official source** *(checked 18 December 2026)*\n- [UIDAI Enrolment & Update FAQ](https://uidai.gov.in/en/contact-support/have-any-question/1014-faqs/enrolment-and-update/aadhaar-update.html)\n- [Aadhaar Amendment Regulations, 2024](https://uidai.gov.in/images/The_Aadhaar_Enrolment_and_Update_Amendment_Regulations_2024_published_on_16_1_2024.pdf)`,
      ].join("\n\n"),
      sources: [],
      requiresDocumentAccess: false,
    };
  }

  if (asksTracking && !asksBroadHowTo) {
    return {
      answer: [
        "**How to Track Your Aadhaar Update Request**",
        `1. Keep the **acknowledgement slip** provided after your submission; it contains your **URN** (Update Request Number), **EID** (Enrolment ID), or **SRN**.`,
        `2. Visit the official **myAadhaar** portal and open **Check Enrolment & Update Status**.`,
        `3. Enter your **EID / URN / SRN** and captcha—processing times vary by UIDAI verification, so check status online rather than assuming a fixed number of days.`,
        `4. Once approved by UIDAI, log in to ` + "`myaadhaar.uidai.gov.in`" + ` with your Aadhaar number and registered-mobile OTP to download your updated **e-Aadhaar PDF**.`,
        `**Official source** *(checked 18 December 2026)*\n- [myAadhaar Status & e-Aadhaar Portal](https://myaadhaar.uidai.gov.in/)`,
      ].join("\n\n"),
      sources: [],
      requiresDocumentAccess: false,
    };
  }

  // Full structured UIDAI procedure guide (for "how to change my name in Aadhaar", spelling mistake, surname, first/full name, or required docs)
  return {
    answer: [
      "**How to change your name on Aadhaar**",
      [
        "**1. Where to apply**",
        "- Aadhaar name changes and demographic name corrections must be submitted **in person** at an authorized **Aadhaar Enrolment / Update Centre** or **Aadhaar Seva Kendra (ASK)** with original supporting documents. UIDAI's `myAadhaar` online demographic flow does not support standalone name updates (it covers Address updates and PoI/PoA document re-uploads).",
        "- **Online appointment booking vs name submission:** Booking an appointment online on `myaadhaar.uidai.gov.in` only reserves a time slot at an Aadhaar Seva Kendra—it does **not** submit or complete your name update online.",
      ].join("\n"),
      [
        "**2. Documents required** *(from UIDAI's current List of Acceptable Documents)*",
        "- **Minor spelling correction:** Submit an accepted original **Proof of Identity (PoI)** containing your photograph and the correct spelling (no Gazette or marriage certificate is needed).",
        "- **Surname change:** Submit an accepted original **Proof of Identity (PoI)** reflecting the updated surname. A Marriage Certificate or Divorce Decree may apply in specific marriage/divorce cases where listed by UIDAI, but is **not universally mandatory for every surname change**.",
        "- **First-name change / Full-name change:** Submit a **Government Gazette Notification** publishing the new name (with address matching your Aadhaar) **together with an old Proof of Identity with photograph** showing the existing Aadhaar name.",
        "- **Beyond permitted update limit:** Name updates are normally capped at **2 times in a lifetime**. Requests beyond the limit require contacting UIDAI (**1947**) and submitting an exception request to your **UIDAI Regional Office** with your **EID** and supporting documents (such as the Gazette Notification and old-name photo PoI, or applicable Marriage/Divorce/Adoption certificate).",
      ].join("\n"),
      [
        "**3. Steps**",
        "1. Verify which category fits your request (minor spelling fix, surname update, first/full-name change, or post-limit exception) and gather the corresponding original accepted documents.",
        "2. Optionally book a centre time slot online via `myaadhaar.uidai.gov.in` (this reserves your visit only; the update is submitted at the centre), or visit an authorized Aadhaar Enrolment Centre / ASK directly.",
        "3. Present your original documents at the counter; the operator scans them, enters the updated name, and completes biometric/OTP authentication.",
        "4. Check the preview on the operator screen before submitting, pay any applicable fee, and collect the **acknowledgement slip** containing your **URN / EID**.",
      ].join("\n"),
      [
        "**4. Fees and processing**",
        "- **Demographic update (including name) performed separately:** **₹75** at an authorized centre.",
        "- **Biometric update performed separately:** generally **₹125**, subject to applicable exemptions (for example, free mandatory biometric updates for children at eligible ages).",
        "- **Demographic update performed together with a biometric update:** **free** under UIDAI's current fee schedule (you do not pay a separate fee for the name update when performed alongside a biometric update).",
        "- **Processing timeline:** Processing times vary depending on UIDAI verification and document validation; no fixed number of days or automatic approval is guaranteed. You can track progress anytime using the acknowledgement number.",
      ].join("\n"),
      [
        "**5. After submission**",
        "- Use your **URN / EID / SRN** from the acknowledgement slip under **Check Enrolment & Update Status** on `myaadhaar.uidai.gov.in` to follow verification progress.",
        "- Once UIDAI approves the update, sign in to `myaadhaar.uidai.gov.in` using OTP verification to download your updated **e-Aadhaar PDF**.",
      ].join("\n"),
      [
        "**Official source** *(checked 18 December 2026)*",
        "- [myAadhaar Official Portal (Appointments, Status & e-Aadhaar)](https://myaadhaar.uidai.gov.in/)",
        "- [UIDAI Enrolment & Update FAQ](https://uidai.gov.in/en/contact-support/have-any-question/1014-faqs/enrolment-and-update/aadhaar-update.html)",
        "- [UIDAI List of Acceptable Supporting Documents](https://uidai.gov.in/images/commdoc/List_of_Supporting_Document_for_Aadhaar_Enrolment_and_Update.pdf)",
        "- [Aadhaar Amendment Regulations, 2024](https://uidai.gov.in/images/The_Aadhaar_Enrolment_and_Update_Amendment_Regulations_2024_published_on_16_1_2024.pdf)",
      ].join("\n"),
      [
        "**How MngWell can help** *(separate optional vault tools — MngWell is independent and is not affiliated with UIDAI)*",
        "- After UIDAI approves your update, you can upload your updated e-Aadhaar PDF to MngWell, check extracted fields, and verify name consistency against your other saved documents.",
      ].join("\n"),
    ].join("\n\n"),
    sources: [],
    requiresDocumentAccess: false,
  };
}

function detectContextFromInput({ doc, question }) {
  const lowerQ = String(question || "").toLowerCase();
  const addressText = String(doc?.extractedFields?.address || "");
  const combined = `${lowerQ} ${addressText.toLowerCase()}`;

  const indianStates = [
    "maharashtra",
    "delhi",
    "karnataka",
    "tamil nadu",
    "telangana",
    "uttar pradesh",
    "gujarat",
    "rajasthan",
    "west bengal",
    "kerala",
    "punjab",
    "haryana",
    "madhya pradesh",
    "bihar",
    "odisha",
    "assam",
    "goa",
    "chandigarh",
  ];
  const matchedState = indianStates.find((st) => new RegExp(`\\b${st}\\b`, "i").test(combined));
  const country = /\b(usa|united\s+states|uk|united\s+kingdom|canada|australia|uae|singapore)\b/i.exec(
    lowerQ
  )?.[1];

  const applicantAge =
    calculateAgeFromDob(doc?.extractedFields?.dateOfBirth) ??
    (Number.isFinite(Number(doc?.extractedFields?.age))
      ? Number(doc.extractedFields.age)
      : (() => {
          const m = lowerQ.match(/\b(?:age\s*(?:is|of)?\s*|i\s*am\s*|aged?\s+)(\d{2})\b/i);
          return m ? Number(m[1]) : null;
        })());

  const reason = /\b(lost|stolen|missing)\b/i.test(lowerQ)
    ? "lost"
    : /\b(damaged|torn|spoiled)\b/i.test(lowerQ)
    ? "damaged"
    : /\b(address\s+change|name\s+change|change\s+in\s+particulars|update\s+details|correction)\b/i.test(
        lowerQ
      )
    ? "change_of_particulars"
    : /\b(pages?\s+exhausted|full)\b/i.test(lowerQ)
    ? "exhausted_pages"
    : "expiry";

  const passportTier = /\btatkaal\b/i.test(lowerQ)
    ? "Tatkaal"
    : /\bnormal\b/i.test(lowerQ)
    ? "Normal"
    : null;

  const dlClass = /\b(transport|commercial|htv|lmv-tr|goods)\b/i.test(
    `${lowerQ} ${doc?.title || ""}`
  )
    ? "Transport"
    : /\b(non-?transport|private|mcwg|lmv)\b/i.test(`${lowerQ} ${doc?.title || ""}`)
    ? "Non-Transport"
    : null;

  const emissionStandard = /\b(bs-?6|bs-?vi)\b/i.test(lowerQ)
    ? "BS-VI"
    : /\b(bs-?4|bs-?iv)\b/i.test(lowerQ)
    ? "BS-IV"
    : /\b(bs-?3|bs-?iii)\b/i.test(lowerQ)
    ? "BS-III"
    : null;

  const vehicleCategory = /\b(2\s*-?wheeler|two\s*-?wheeler|bike|scooter|motorcycle)\b/i.test(lowerQ)
    ? "Two-Wheeler"
    : /\b(4\s*-?wheeler|four\s*-?wheeler|car|suv|sedan)\b/i.test(lowerQ)
    ? "Four-Wheeler"
    : null;

  return {
    country: country ? country.toUpperCase() : "India",
    state: matchedState
      ? matchedState.replace(/\b\w/g, (c) => c.toUpperCase())
      : null,
    applicantAge,
    reason,
    passportTier,
    dlClass,
    emissionStandard,
    vehicleCategory,
  };
}

export function findAuthoritativeGuide(docOrText, guides = VERIFIED_RENEWAL_CATALOG) {
  const pool = getNormalizedRenewalGuides(guides);
  const hay =
    typeof docOrText === "string"
      ? docOrText.toLowerCase()
      : `${docOrText?.docType || ""} ${docOrText?.title || ""}`.toLowerCase();

  const matchers = [
    { id: "puc-renewal", pattern: /\b(puc|pollution\s*(?:under\s*control|certificate))\b/i },
    { id: "health-insurance", pattern: /\b(health\s*insurance|mediclaim|medical\s*insurance)\b/i },
    { id: "life-insurance", pattern: /\b(life\s*insurance|term\s*(?:plan|insurance|policy)|lic)\b/i },
    { id: "vehicle-rc", pattern: /\b(vehicle\s*rc|registration\s*certificate|\brc\b|rto\s*rc)\b/i },
    { id: "driving-licence", pattern: /\b(driving|licen[cs]e|license|\bdl\b)\b/i },
    { id: "passport", pattern: /\bpassport\b/i },
    { id: "vehicle-insurance", pattern: /\b(vehicle\s*insurance|motor\s*insurance|car\s*insurance|bike\s*insurance|insurance)\b/i },
    { id: "aadhaar-update", pattern: /\b(aadhaar|aadhar|uidai)\b/i },
    { id: "pan", pattern: /\b(pan\s*card|\bpan\b|permanent\s*account)\b/i },
    { id: "educational-certificate", pattern: /\b(educational|education|degree|marksheet|transcript|diploma)\b/i },
    { id: "property-document", pattern: /\b(property|sale\s*deed|title\s*deed|lease|registry|mutation)\b/i },
    { id: "appliance-warranty", pattern: /\b(warranty|guarantee|amc|appliance)\b/i },
    { id: "receipt-invoice", pattern: /\b(receipt|invoice|tax\s*invoice|billing)\b/i },
  ];

  for (const m of matchers) {
    if (m.pattern.test(hay)) {
      return pool.find((g) => g.id === m.id) || null;
    }
  }
  return null;
}

/**
 * Dynamically builds a structured, verified renewal plan separated cleanly into:
 * 1. Personalized / Context Status
 * 2. Official / Government Procedures (Mandatory vs Conditional/Optional + Source Transparency)
 * 3. Conditional / Context-Dependent Prompts (asks for missing factors when they materially affect requirements)
 * 4. MngWell Actions (strictly separated from government/official requirements)
 */
export function buildDynamicRenewalPlan({ doc = null, guide = null, question = "" }) {
  const resolvedGuide =
    (guide ? normalizeRenewalGuide(guide) : null) ||
    findAuthoritativeGuide(doc || question) ||
    null;

  const ctx = detectContextFromInput({ doc, question });
  const days = doc?.expiryDate ? getDaysUntilExpiry(doc.expiryDate) : null;
  const formattedExpiry = doc?.expiryDate ? formatHumanDate(doc.expiryDate) : null;

  let statusLine = "No expiry date is saved for this document.";
  let urgency = "no_expiry";
  if (formattedExpiry && days !== null) {
    if (days < 0) {
      urgency = "expired";
      statusLine = `**Expiry Date:** ${formattedExpiry} (Expired ${Math.abs(days)} day(s) ago — **renewal is needed now**).`;
    } else if (days <= 30) {
      urgency = "due_soon";
      statusLine = `**Expiry Date:** ${formattedExpiry} (${days} day(s) left — **renewal due soon**).`;
    } else if (days <= 90) {
      urgency = "upcoming";
      statusLine = `**Expiry Date:** ${formattedExpiry} (${days} day(s) left — **upcoming renewal window**).`;
    } else {
      urgency = "up_to_date";
      statusLine = `**Expiry Date:** ${formattedExpiry} (${days} day(s) left — **currently valid; renewal is not urgently needed yet**).`;
    }
  }

  const missingContextPrompts = [];
  const dynamicNotes = [];
  const categoryId = resolvedGuide?.id || "generic";

  if (categoryId === "driving-licence") {
    if (ctx.applicantAge !== null) {
      if (ctx.applicantAge >= 40) {
        dynamicNotes.push(
          `Based on applicant age (${ctx.applicantAge}), **Form 1A (Medical Certificate)** applies in addition to Form 2.`
        );
      } else {
        dynamicNotes.push(
          `Based on applicant age (${ctx.applicantAge}), **Form 1 (self-declaration)** generally applies for non-transport licences (Form 1A applies only if renewing a transport class).`
        );
      }
    } else {
      missingContextPrompts.push(
        "your **age** and **licence class** (Non-Transport vs Transport) to confirm whether Form 1 or medical certificate Form 1A is required"
      );
    }
    if (!ctx.state) {
      missingContextPrompts.push("your **state RTO** (fee schedules and contactless eKYC rules vary by state)");
    }
    if (urgency === "expired" && days !== null && Math.abs(days) > 365) {
      dynamicNotes.push(
        "Because your licence expired over 1 year ago, state RTO rules may require late fees and a **driving competence re-test**."
      );
    }
  } else if (categoryId === "passport") {
    if (ctx.passportTier) {
      dynamicNotes.push(`Selected processing tier: **${ctx.passportTier}** Re-issue of Passport.`);
    } else {
      missingContextPrompts.push("whether you prefer **Normal** or **Tatkaal** processing");
    }
    if (ctx.reason !== "expiry") {
      dynamicNotes.push(`Re-issue reason noted: **${ctx.reason.replace(/_/g, " ")}** — carry reason-specific supporting documents.`);
    } else {
      missingContextPrompts.push(
        "your **reason for re-issue** (validity expiry, exhausted pages, address/name change, or lost/damaged) so exact supporting annexures can be confirmed"
      );
    }
  } else if (categoryId === "puc-renewal") {
    if (ctx.vehicleCategory || ctx.emissionStandard) {
      dynamicNotes.push(
        `Vehicle context noted: ${[ctx.vehicleCategory, ctx.emissionStandard].filter(Boolean).join(" / ")}.`
      );
    } else {
      missingContextPrompts.push(
        "your **vehicle category** and **emission standard** (e.g., BS-IV vs BS-VI) to confirm exact PUC validity duration"
      );
    }
  } else if (categoryId === "vehicle-insurance") {
    if (urgency === "expired") {
      dynamicNotes.push(
        "Because the policy appears expired, your insurer may require a **vehicle inspection** before issuing renewal cover (and NCB lapses after 90 days of break-in)."
      );
    }
  } else if (categoryId === "vehicle-rc" || categoryId === "property-document") {
    if (!ctx.state) {
      missingContextPrompts.push("your **state** so jurisdiction-specific rules and green tax/stamp duties can be accounted for");
    }
  }

  if (!resolvedGuide) {
    return {
      title: `${doc?.title || "Document"} Renewal Guidance`,
      statusLine: doc ? statusLine : null,
      authority: "Relevant Issuing Authority",
      officialUrl: null,
      jurisdiction: ctx.state ? `${ctx.country} (${ctx.state})` : ctx.country,
      lastUpdated: "Not verified",
      governmentSteps: [
        {
          text: "Verify the current expiry or renewal rules directly on the issuing authority's official portal.",
          mandatory: true,
        },
        {
          text: "Prepare your existing document copy and government identity/address proofs.",
          mandatory: true,
        },
      ],
      requiredDocuments: [],
      conditionalRequirements: [
        "Requirements, prescribed fees, and deadlines depend on your country/state and specific issuing authority.",
      ],
      dynamicNotes,
      missingContextPrompts: [
        ...missingContextPrompts,
        "your **country and state** and exact **document type**",
      ],
      mngwellActions: DEFAULT_MNGWELL_ACTIONS,
    };
  }

  const jurisdictionDisplay = ctx.state
    ? `${resolvedGuide.jurisdiction} — State: ${ctx.state}`
    : resolvedGuide.jurisdiction;

  return {
    id: resolvedGuide.id,
    title: doc?.title ? `${doc.title} Renewal Plan (${resolvedGuide.title})` : resolvedGuide.title,
    statusLine: doc ? statusLine : null,
    authority: resolvedGuide.authority,
    officialUrl: resolvedGuide.officialUrl,
    additionalSources: resolvedGuide.additionalSources || [],
    jurisdiction: jurisdictionDisplay,
    lastUpdated: resolvedGuide.lastUpdated || "Not verified",
    governmentSteps: resolvedGuide.governmentSteps || [],
    requiredDocuments: resolvedGuide.requiredDocuments || [],
    conditionalRequirements: resolvedGuide.conditionalRequirements || [],
    dynamicNotes,
    missingContextPrompts,
    mngwellActions: resolvedGuide.mngwellActions || DEFAULT_MNGWELL_ACTIONS,
  };
}

export function renderDynamicRenewalPlanMarkdown(plan) {
  const blocks = [`### ${plan.title}`];
  if (plan.statusLine) blocks.push(plan.statusLine);

  const metaLines = [
    `**Official Source:** ${plan.authority}`,
    plan.officialUrl ? `**Official Link:** [${plan.officialUrl}](${plan.officialUrl})` : null,
    ...(plan.additionalSources || []).map((s) => `**Related Portal:** [${s.label}](${s.url})`),
    `**Jurisdiction:** ${plan.jurisdiction}`,
    `**Last Verified:** ${plan.lastUpdated}`,
  ].filter(Boolean);
  blocks.push(metaLines.join("\n"));

  if (plan.dynamicNotes?.length) {
    blocks.push(`**Context Applied:**\n${plan.dynamicNotes.map((n) => `- ${n}`).join("\n")}`);
  }

  if (plan.governmentSteps?.length) {
    const stepLines = plan.governmentSteps.map((s, idx) => {
      const tag = s.mandatory ? "[Mandatory]" : s.condition ? "[Conditional]" : "[Optional]";
      const cond = s.condition ? ` *(${s.condition})*` : "";
      return `${idx + 1}. **${tag}** ${s.text}${cond}`;
    });
    blocks.push(`#### Official / Government Procedures\n${stepLines.join("\n")}`);
  }

  if (plan.requiredDocuments?.length) {
    const docLines = plan.requiredDocuments.map((d) => {
      const tag = d.mandatory ? "[Mandatory]" : d.condition ? "[Conditional]" : "[Optional]";
      const cond = d.condition ? ` — *${d.condition}*` : "";
      return `- **${tag}** ${d.label}${cond}`;
    });
    blocks.push(`**Required & Conditional Documents:**\n${docLines.join("\n")}`);
  }

  if (plan.conditionalRequirements?.length) {
    blocks.push(
      `**Conditional Rules & Timing Notes:**\n${plan.conditionalRequirements
        .map((c) => `- ${c}`)
        .join("\n")}`
    );
  }

  if (plan.missingContextPrompts?.length) {
    blocks.push(
      `**To Tailor This Further:** Share ${plan.missingContextPrompts.join(", ")}.`
    );
  }

  if (plan.mngwellActions?.length) {
    blocks.push(
      `#### MngWell Actions *(Vault Management — Not an Official Requirement)*\n${plan.mngwellActions
        .map((a) => `- ${a}`)
        .join("\n")}`
    );
  }

  return blocks.join("\n\n");
}
