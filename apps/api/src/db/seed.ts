/**
 * Synthetic demo data. Every person, record and number here is invented. Safe to run repeatedly: it
 * does nothing if the demo administrator already exists. All accounts use the password Password123!.
 */
import bcrypt from 'bcryptjs';
import { DateTime } from 'luxon';
import type pg from 'pg';
import { pool } from './pool.js';
import { withTransaction } from './tx.js';

export const DEMO_PASSWORD = 'Password123!';

const DEPARTMENTS = [
  { code: 'GEN', name: 'General Medicine', timezone: 'Asia/Kolkata' },
  { code: 'CARD', name: 'Cardiology', timezone: 'Asia/Kolkata' },
  { code: 'PED', name: 'Paediatrics', timezone: 'Asia/Kolkata' },
  { code: 'TELE', name: 'Telehealth (UK)', timezone: 'Europe/London' },
];

const STAFF = [
  { email: 'reception@medicore.test', name: 'Priya Nair', role: 'receptionist', dept: 'GEN', phone: '+919800000101' },
  {
    email: 'dr.mehta@medicore.test',
    name: 'Dr Arjun Mehta',
    role: 'doctor',
    dept: 'GEN',
    title: 'Consultant',
    specialty: 'General Medicine',
    license: 'SYN-DOC-0001',
  },
  {
    email: 'dr.rao@medicore.test',
    name: 'Dr Kavya Rao',
    role: 'doctor',
    dept: 'CARD',
    title: 'Consultant',
    specialty: 'Cardiology',
    license: 'SYN-DOC-0002',
  },
  {
    email: 'dr.evans@medicore.test',
    name: 'Dr Sam Evans',
    role: 'doctor',
    dept: 'TELE',
    title: 'GP',
    specialty: 'Family Medicine',
    license: 'SYN-DOC-0003',
    tz: 'Europe/London',
  },
  { email: 'nurse.thomas@medicore.test', name: 'Anita Thomas', role: 'nurse', dept: 'GEN', title: 'Staff Nurse', phone: '+919800000102' },
  { email: 'nurse.das@medicore.test', name: 'Rohan Das', role: 'nurse', dept: 'CARD', title: 'Staff Nurse' },
  { email: 'lab@medicore.test', name: 'Rahul Verma', role: 'lab_technician', dept: 'GEN', title: 'Lab Technologist' },
  { email: 'billing@medicore.test', name: 'Meena Iyer', role: 'billing_officer', dept: 'GEN', title: 'Billing Officer' },
  { email: 'admin@medicore.test', name: 'Vikram Singh', role: 'hospital_admin', dept: 'GEN', title: 'Hospital Administrator' },
] as const;

const PORTAL_PATIENTS = [
  {
    email: 'asha.patient@medicore.test',
    given: 'Asha',
    family: 'Kapoor',
    dob: '1988-04-12',
    sex: 'female',
    phone: '+919811000001',
    city: 'Pune',
    consents: { treatment: true, data_sharing: true, communications: true, research: false },
  },
  {
    email: 'ravi.patient@medicore.test',
    given: 'Ravi',
    family: 'Shah',
    dob: '1975-09-30',
    sex: 'male',
    phone: '+919811000002',
    city: 'Mumbai',
    consents: { treatment: true, data_sharing: false, communications: true, research: false },
  },
  {
    email: 'meera.patient@medicore.test',
    given: 'Meera',
    family: 'Joshi',
    dob: '1994-01-22',
    sex: 'female',
    phone: '+919811000003',
    city: 'Bengaluru',
    consents: { treatment: true, data_sharing: true, communications: false, research: true },
  },
] as const;

const MEDICATIONS = [
  ['PARA500', 'Paracetamol', 'tablet', 'mg', ['oral'], 250, 1000, 4000, null],
  ['AMOX500', 'Amoxicillin', 'capsule', 'mg', ['oral'], 250, 1000, 3000, 'penicillin'],
  ['IBU400', 'Ibuprofen', 'tablet', 'mg', ['oral'], 200, 800, 2400, 'nsaid'],
  ['METF500', 'Metformin', 'tablet', 'mg', ['oral'], 500, 1000, 2000, null],
  ['ATOR20', 'Atorvastatin', 'tablet', 'mg', ['oral'], 10, 80, 80, null],
  ['SALB100', 'Salbutamol', 'inhaler', 'mcg', ['inhaled'], 100, 200, 800, null],
  ['INSREG', 'Insulin (regular)', 'injection', 'units', ['sc', 'iv'], 1, 50, 150, null],
  ['CEFT1G', 'Ceftriaxone', 'injection', 'g', ['iv', 'im'], 0.5, 2, 4, 'cephalosporin'],
] as const;

// code, name, loinc, specimen, unit, alt_unit, alt_factor, ref_low, ref_high, crit_low, crit_high, plaus_low, plaus_high, tat_hours
const LAB_TESTS = [
  ['GLU', 'Glucose (fasting)', '1558-6', 'plasma', 'mg/dL', 'mmol/L', 18.016, 70, 99, 40, 400, 5, 2000, 4],
  ['HB', 'Haemoglobin', '718-7', 'blood', 'g/dL', 'g/L', 0.1, 12, 17, 7, 20, 1, 25, 4],
  ['K', 'Potassium', '2823-3', 'serum', 'mmol/L', null, null, 3.5, 5.1, 2.5, 6.5, 0.5, 15, 4],
  ['CREA', 'Creatinine', '2160-0', 'serum', 'mg/dL', 'umol/L', 0.0113, 0.6, 1.3, null, 10, 0.05, 30, 6],
  ['TSH', 'Thyroid stimulating hormone', '3016-3', 'serum', 'mIU/L', null, null, 0.4, 4.0, null, null, 0.001, 150, 24],
  ['CRP', 'C-reactive protein', '1988-5', 'serum', 'mg/L', null, null, 0, 5, null, null, 0, 500, 6],
  ['HBA1C', 'Haemoglobin A1c', '4548-4', 'blood', '%', null, null, 4, 5.6, null, null, 2, 20, 48],
] as const;

const SERVICES = [
  ['CONS-GEN', 'General consultation', 80_000],
  ['CONS-SPEC', 'Specialist consultation', 150_000],
  ['TELE', 'Telehealth consultation', 60_000],
  ['LAB-BASIC', 'Basic laboratory test', 35_000],
  ['LAB-PANEL', 'Laboratory panel', 120_000],
  ['PROC-MINOR', 'Minor procedure', 250_000],
] as const;

const GIVEN = [
  'Aarav',
  'Diya',
  'Kabir',
  'Isha',
  'Vihaan',
  'Ananya',
  'Reyansh',
  'Saanvi',
  'Arjun',
  'Myra',
  'Aditya',
  'Kiara',
  'Rohan',
  'Tara',
  'Neel',
  'Zara',
];
const FAMILY = ['Sharma', 'Patel', 'Reddy', 'Gupta', 'Menon', 'Singh', 'Bose', 'Kulkarni', 'Iyer', 'Chopra', 'Pillai', 'Mishra'];
const CITIES = ['Pune', 'Mumbai', 'Bengaluru', 'Chennai', 'Delhi', 'Hyderabad', 'Kolkata'];

/** Small deterministic PRNG so the synthetic population is the same on every machine. */
function prng(seed: number) {
  let s = seed;
  return () => (s = (s * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
}

async function ids(db: pg.PoolClient) {
  const users = await db.query<{ id: string; email: string }>('SELECT id, email FROM users');
  const depts = await db.query<{ id: string; code: string }>('SELECT id, code FROM departments');
  return { user: (e: string) => users.rows.find((u) => u.email === e)!.id, dept: (c: string) => depts.rows.find((d) => d.code === c)!.id };
}

export async function seed() {
  const existing = await pool.query(`SELECT 1 FROM users WHERE email = 'admin@medicore.test'`);
  if (existing.rowCount) return { skipped: true };
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);

  await withTransaction(async (db) => {
    for (const d of DEPARTMENTS)
      await db.query('INSERT INTO departments (code, name, timezone) VALUES ($1, $2, $3)', [d.code, d.name, d.timezone]);
    for (const m of MEDICATIONS)
      await db.query(
        `INSERT INTO medications (code, name, form, unit, routes, min_single_dose, max_single_dose, max_daily_dose, allergy_class) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        m as unknown as unknown[],
      );
    for (const t of LAB_TESTS)
      await db.query(
        `INSERT INTO lab_tests (code, name, loinc, specimen, unit, alt_unit, alt_factor, ref_low, ref_high, critical_low, critical_high, plausible_low, plausible_high, turnaround_hours)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        t as unknown as unknown[],
      );
    for (const s of SERVICES)
      await db.query('INSERT INTO service_catalog (code, description, price_minor) VALUES ($1, $2, $3)', s as unknown as unknown[]);

    const depts = await db.query<{ id: string; code: string }>('SELECT id, code FROM departments');
    const deptId = (c: string) => depts.rows.find((d) => d.code === c)!.id;
    for (const s of STAFF) {
      const { rows } = await db.query<{ id: string }>(
        `INSERT INTO users (email, full_name, phone, password_hash, role, mfa_enabled) VALUES ($1, $2, $3, $4, $5, true) RETURNING id`,
        [s.email, s.name, 'phone' in s ? s.phone : '+919800000199', hash, s.role],
      );
      await db.query(
        'INSERT INTO staff_profiles (user_id, department_id, title, specialty, license_number, timezone) VALUES ($1, $2, $3, $4, $5, $6)',
        [
          rows[0]!.id,
          deptId(s.dept),
          'title' in s ? s.title : null,
          'specialty' in s ? s.specialty : null,
          'license' in s ? s.license : null,
          'tz' in s ? s.tz : 'Asia/Kolkata',
        ],
      );
    }
    const { user, dept } = await ids(db);

    // Working hours (wall-clock, in each doctor's zone).
    const sched = async (email: string, code: string, days: number[], start: string, end: string, slot: number, tz: string) => {
      for (const d of days)
        await db.query(
          `INSERT INTO provider_schedules (provider_id, department_id, weekday, start_time, end_time, slot_minutes, timezone) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [user(email), dept(code), d, start, end, slot, tz],
        );
    };
    await sched('dr.mehta@medicore.test', 'GEN', [1, 2, 3, 4, 5, 6], '09:00', '13:00', 15, 'Asia/Kolkata');
    await sched('dr.mehta@medicore.test', 'GEN', [1, 2, 3, 4, 5], '14:00', '17:00', 15, 'Asia/Kolkata');
    await sched('dr.rao@medicore.test', 'CARD', [1, 3, 5], '10:00', '16:00', 30, 'Asia/Kolkata');
    await sched('dr.evans@medicore.test', 'TELE', [1, 2, 3, 4, 5], '09:00', '12:00', 20, 'Europe/London');

    // Portal patients.
    const patientIds: Record<string, string> = {};
    for (const p of PORTAL_PATIENTS) {
      const u = await db.query<{ id: string }>(
        `INSERT INTO users (email, full_name, phone, password_hash, role) VALUES ($1, $2, $3, $4, 'patient') RETURNING id`,
        [p.email, `${p.given} ${p.family}`, p.phone, hash],
      );
      const r = await db.query<{ id: string }>(
        `INSERT INTO patients (user_id, given_name, family_name, date_of_birth, sex, phone, email, city, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [u.rows[0]!.id, p.given, p.family, p.dob, p.sex, p.phone, p.email, p.city, user('reception@medicore.test')],
      );
      patientIds[p.given] = r.rows[0]!.id;
      for (const [type, granted] of Object.entries(p.consents))
        await consent(db, r.rows[0]!.id, type, granted, user('reception@medicore.test'));
    }

    // A synthetic population without portal accounts, for reports.
    const rand = prng(42);
    const population: string[] = [];
    for (let i = 0; i < 60; i++) {
      const age = Math.floor(rand() * 85) + 1;
      const dob = DateTime.now()
        .minus({ years: age, days: Math.floor(rand() * 360) })
        .toISODate()!;
      const r = await db.query<{ id: string }>(
        `INSERT INTO patients (given_name, family_name, date_of_birth, sex, phone, city, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [
          GIVEN[i % GIVEN.length],
          `${FAMILY[Math.floor(rand() * FAMILY.length)]}`,
          dob,
          rand() < 0.5 ? 'female' : 'male',
          `+9198220${String(10000 + i)}`,
          CITIES[Math.floor(rand() * CITIES.length)],
          user('reception@medicore.test'),
        ],
      );
      population.push(r.rows[0]!.id);
      for (const t of ['treatment', 'communications']) await consent(db, r.rows[0]!.id, t, true, user('reception@medicore.test'));
    }

    // Last 30 days of history: appointments, encounters and lab orders with realistic timings.
    const mehta = user('dr.mehta@medicore.test');
    const rao = user('dr.rao@medicore.test');
    const tests = ['GLU', 'HB', 'K', 'CREA', 'CRP', 'HBA1C'];
    for (let day = 30; day >= 1; day--) {
      const date = DateTime.now().setZone('Asia/Kolkata').minus({ days: day });
      if (date.weekday === 7) continue;
      for (const [doctor, code, slot, first] of [
        [mehta, 'GEN', 15, 9],
        [rao, 'CARD', 30, 10],
      ] as const) {
        if (doctor === rao && ![1, 3, 5].includes(date.weekday)) continue;
        const count = 3 + Math.floor(rand() * 5);
        for (let k = 0; k < count; k++) {
          const patient = population[Math.floor(rand() * population.length)]!;
          const start = date.set({ hour: first, minute: 0, second: 0, millisecond: 0 }).plus({ minutes: k * slot * 2 });
          const end = start.plus({ minutes: slot });
          const roll = rand();
          const status = roll < 0.75 ? 'completed' : roll < 0.88 ? 'cancelled' : 'no_show';
          const checkedIn = status === 'completed' ? start.minus({ minutes: Math.floor(rand() * 20) }) : null;
          const a = await db
            .query<{ id: string }>(
              `INSERT INTO appointments (patient_id, provider_id, department_id, starts_at, ends_at, timezone, status, booked_by, checked_in_at, cancelled_at, cancel_reason, created_at)
             VALUES ($1,$2,$3,$4,$5,'Asia/Kolkata',$6,$7,$8,$9,$10,$11) ON CONFLICT DO NOTHING RETURNING id`,
              [
                patient,
                doctor,
                dept(code),
                start.toISO(),
                end.toISO(),
                status,
                user('reception@medicore.test'),
                checkedIn?.toISO() ?? null,
                status === 'cancelled' ? start.minus({ days: 1 }).toISO() : null,
                status === 'cancelled' ? 'Patient request' : null,
                start.minus({ days: 3 }).toISO(),
              ],
            )
            .catch(() => ({ rows: [] as { id: string }[] }));
          if (!a.rows[0] || status !== 'completed') continue;
          await db.query(
            `INSERT INTO care_team_members (patient_id, user_id, relationship, created_by) VALUES ($1, $2, 'attending', $2) ON CONFLICT DO NOTHING`,
            [patient, doctor],
          );
          const seen = checkedIn!.plus({ minutes: 5 + Math.floor(rand() * 40) });
          const e = await db.query<{ id: string }>(
            `INSERT INTO encounters (appointment_id, patient_id, provider_id, department_id, status, started_at, ended_at, chief_complaint)
             VALUES ($1,$2,$3,$4,'finished',$5,$6,'Routine review (synthetic)') RETURNING id`,
            [a.rows[0].id, patient, doctor, dept(code), seen.toISO(), seen.plus({ minutes: 15 }).toISO()],
          );
          if (rand() < 0.6) {
            const test = tests[Math.floor(rand() * tests.length)]!;
            const ordered = seen.plus({ minutes: 10 });
            const collected = ordered.plus({ minutes: 10 + Math.floor(rand() * 50) });
            const resulted = collected.plus({ minutes: 60 + Math.floor(rand() * 600) });
            const lo = await db.query<{ id: string }>(
              `INSERT INTO lab_orders (encounter_id, patient_id, ordered_by, test_code, priority, status, collected_at, collected_by, resulted_at, verified_at, verified_by, created_at, updated_at)
               VALUES ($1,$2,$3,$4,$5,'verified',$6,$7,$8,$9,$3,$10,$9) RETURNING id`,
              [
                e.rows[0]!.id,
                patient,
                doctor,
                test,
                rand() < 0.15 ? 'urgent' : 'routine',
                collected.toISO(),
                user('lab@medicore.test'),
                resulted.toISO(),
                resulted.plus({ minutes: 30 }).toISO(),
                ordered.toISO(),
              ],
            );
            const t = LAB_TESTS.find((x) => x[0] === test)!;
            const value = Math.round((Number(t[7]) + rand() * (Number(t[8]) - Number(t[7])) * 1.3) * 10) / 10;
            const flag = value > Number(t[8]) ? 'high' : value < Number(t[7]) ? 'low' : 'normal';
            await db.query(
              `INSERT INTO lab_results (lab_order_id, patient_id, value, unit, entered_value, entered_unit, ref_low, ref_high, flag, entered_by, created_at)
               VALUES ($1,$2,$3,$4,$3,$4,$5,$6,$7,$8,$9)`,
              [lo.rows[0]!.id, patient, value, t[4], t[7], t[8], flag, user('lab@medicore.test'), resulted.toISO()],
            );
          }
        }
      }
    }

    // Asha: a finished visit with a diagnosis, an active prescription and a verified result; Nurse Thomas on her team.
    const asha = patientIds.Asha!;
    await db.query(
      `INSERT INTO allergies (patient_id, substance, reaction, severity, recorded_by) VALUES ($1, 'penicillin', 'Rash', 'moderate', $2)`,
      [asha, mehta],
    );
    for (const [uid, rel] of [
      [mehta, 'attending'],
      [user('nurse.thomas@medicore.test'), 'nurse'],
    ] as const)
      await db.query(`INSERT INTO care_team_members (patient_id, user_id, relationship, created_by) VALUES ($1, $2, $3, $4)`, [
        asha,
        uid,
        rel,
        mehta,
      ]);
    const past = DateTime.now().setZone('Asia/Kolkata').minus({ days: 40 }).set({ hour: 11, minute: 0, second: 0, millisecond: 0 });
    const pa = await db.query<{ id: string }>(
      `INSERT INTO appointments (patient_id, provider_id, department_id, starts_at, ends_at, timezone, status, booked_by, checked_in_at)
       VALUES ($1,$2,$3,$4,$5,'Asia/Kolkata','completed',$6,$4) RETURNING id`,
      [asha, mehta, dept('GEN'), past.toISO(), past.plus({ minutes: 15 }).toISO(), user('reception@medicore.test')],
    );
    const enc = await db.query<{ id: string }>(
      `INSERT INTO encounters (appointment_id, patient_id, provider_id, department_id, status, started_at, ended_at, chief_complaint, clinical_notes, vitals)
       VALUES ($1,$2,$3,$4,'finished',$5,$6,'Fatigue and thirst','Synthetic note: advised diet review and fasting glucose test.',$7) RETURNING id`,
      [
        pa.rows[0]!.id,
        asha,
        mehta,
        dept('GEN'),
        past.plus({ minutes: 5 }).toISO(),
        past.plus({ minutes: 20 }).toISO(),
        JSON.stringify({ systolic: 124, diastolic: 82, heartRate: 76, temperatureC: 36.8, spo2: 98 }),
      ],
    );
    await db.query(
      `INSERT INTO diagnoses (encounter_id, patient_id, code, description, kind, recorded_by) VALUES ($1,$2,'R73.03','Prediabetes (synthetic)','confirmed',$3)`,
      [enc.rows[0]!.id, asha, mehta],
    );
    await db.query(
      `INSERT INTO medication_orders (encounter_id, patient_id, prescriber_id, medication_code, dose, unit, route, frequency_per_day, duration_days, status, signed_at, instructions)
       VALUES ($1,$2,$3,'METF500',500,'mg','oral',2,90,'active',$4,'Take with meals')`,
      [enc.rows[0]!.id, asha, mehta, past.plus({ minutes: 18 }).toISO()],
    );
    const lo = await db.query<{ id: string }>(
      `INSERT INTO lab_orders (encounter_id, patient_id, ordered_by, test_code, status, collected_at, collected_by, resulted_at, verified_at, verified_by, created_at)
       VALUES ($1,$2,$3,'GLU','verified',$4,$5,$6,$7,$3,$8) RETURNING id`,
      [
        enc.rows[0]!.id,
        asha,
        mehta,
        past.plus({ hours: 1 }).toISO(),
        user('lab@medicore.test'),
        past.plus({ hours: 3 }).toISO(),
        past.plus({ hours: 4 }).toISO(),
        past.plus({ minutes: 19 }).toISO(),
      ],
    );
    await db.query(
      `INSERT INTO lab_results (lab_order_id, patient_id, value, unit, entered_value, entered_unit, ref_low, ref_high, flag, entered_by) VALUES ($1,$2,112,'mg/dL',112,'mg/dL',70,99,'high',$3)`,
      [lo.rows[0]!.id, asha, user('lab@medicore.test')],
    );

    // Ravi is under Cardiology only (Dr Mehta has NO relationship with him: the cross-patient access demo).
    const ravi = patientIds.Ravi!;
    await db.query(
      `INSERT INTO care_team_members (patient_id, user_id, relationship, created_by) VALUES ($1, $2, 'attending', $2), ($1, $3, 'nurse', $2)`,
      [ravi, rao, user('nurse.das@medicore.test')],
    );
    const rp = DateTime.now().setZone('Asia/Kolkata').minus({ hours: 3 });
    const ra = await db.query<{ id: string }>(
      `INSERT INTO appointments (patient_id, provider_id, department_id, starts_at, ends_at, timezone, status, booked_by, checked_in_at)
       VALUES ($1,$2,$3,$4,$5,'Asia/Kolkata','in_progress',$6,$4) RETURNING id`,
      [ravi, rao, dept('CARD'), rp.toISO(), rp.plus({ minutes: 30 }).toISO(), user('reception@medicore.test')],
    );
    const re = await db.query<{ id: string }>(
      `INSERT INTO encounters (appointment_id, patient_id, provider_id, department_id, status, started_at, chief_complaint) VALUES ($1,$2,$3,$4,'in_progress',$5,'Palpitations') RETURNING id`,
      [ra.rows[0]!.id, ravi, rao, dept('CARD'), rp.plus({ minutes: 5 }).toISO()],
    );
    await db.query(
      `INSERT INTO lab_orders (encounter_id, patient_id, ordered_by, test_code, priority, status, collected_at, collected_by) VALUES ($1,$2,$3,'K','urgent','in_progress',$4,$5)`,
      [re.rows[0]!.id, ravi, rao, rp.plus({ minutes: 20 }).toISO(), user('nurse.das@medicore.test')],
    );
    await db.query(`INSERT INTO lab_orders (encounter_id, patient_id, ordered_by, test_code, priority) VALUES ($1,$2,$3,'TSH','routine')`, [
      re.rows[0]!.id,
      ravi,
      rao,
    ]);
  });
  return { seeded: true };
}

async function consent(db: pg.PoolClient, patientId: string, type: string, granted: boolean, by: string) {
  const status = granted ? 'granted' : 'revoked';
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO consents (patient_id, type, status, method, recorded_by) VALUES ($1, $2, $3, 'in_person', $4) RETURNING id`,
    [patientId, type, status, by],
  );
  await db.query(
    `INSERT INTO consent_events (consent_id, patient_id, type, status, method, changed_by, note) VALUES ($1,$2,$3,$4,'in_person',$5,'Seed data')`,
    [rows[0]!.id, patientId, type, status, by],
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  seed()
    .then((r) => {
      console.log(JSON.stringify(r));
      return pool.end();
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
