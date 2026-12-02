export interface Patient {
  id: number;
  medical_record_number: string;
  first_name: string;
  last_name: string;
  phone: string;
  age: number;
  gender: 'Male' | 'Female';
  email: string | null;
  created_at: Date;
  updated_at: Date;
}

/** A patients row as stored (the export): birth_year, where the dashboard's Patient shows age. */
export interface PatientRecord extends Omit<Patient, 'age'> {
  birth_year: number;
}

export interface CreatePatientDTO {
  first_name: string;
  last_name: string;
  phone: string;
  age: number;
  gender: 'Male' | 'Female';
  email?: string;
}

export interface UpdatePatientDTO {
  first_name?: string;
  last_name?: string;
  phone?: string;
  gender?: 'Male' | 'Female';
  email?: string;
}
