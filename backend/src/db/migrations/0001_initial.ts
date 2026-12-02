// The schema exactly as database/schema.sql had it before migrations existed (Stage 3).
// Never edit a migration that has run anywhere: the migrator's checksum refuses it.
// To change the schema, add the next numbered file.
export const up = /* sql */ `
CREATE TABLE admins (
  id SERIAL PRIMARY KEY,
  username VARCHAR(50) UNIQUE NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE patients (
  id SERIAL PRIMARY KEY,
  medical_record_number VARCHAR(20) UNIQUE NOT NULL,
  first_name VARCHAR(50) NOT NULL,
  last_name VARCHAR(50) NOT NULL,
  phone VARCHAR(30) UNIQUE NOT NULL,
  birth_year INTEGER NOT NULL,
  gender VARCHAR(10) NOT NULL,
  email VARCHAR(100),
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT check_gender CHECK (gender IN ('Male', 'Female'))
);

CREATE TABLE appointments (
  id SERIAL PRIMARY KEY,
  patient_id INTEGER NOT NULL,
  appointment_date DATE NOT NULL,
  appointment_time TIME NOT NULL,
  visit_reason VARCHAR(255),
  notes TEXT,
  status VARCHAR(20) DEFAULT 'Pending',
  created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_patient FOREIGN KEY (patient_id) REFERENCES patients(id) ON DELETE RESTRICT,
  CONSTRAINT check_status CHECK (status IN ('Pending', 'Confirmed', 'Completed', 'Cancelled', 'NoShow'))
);

-- Double-booking guard: one Pending/Confirmed appointment per date+time. A slot frees up again
-- once its appointment is Cancelled, Completed or NoShow. Services catch it by this name (409).
CREATE UNIQUE INDEX unique_active_appointment
  ON appointments (appointment_date, appointment_time)
  WHERE status IN ('Pending', 'Confirmed');

-- patients.phone and medical_record_number are already indexed through their UNIQUE constraints.
CREATE INDEX idx_appointments_date ON appointments (appointment_date);
CREATE INDEX idx_appointments_patient ON appointments (patient_id);
`;
