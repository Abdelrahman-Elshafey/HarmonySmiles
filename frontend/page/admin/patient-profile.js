const STATUS_BADGE_CLASS = {
  Pending: 'bg-warning text-dark',
  Confirmed: 'bg-success',
  Cancelled: 'bg-secondary',
  Completed: 'bg-primary',
  NoShow: 'bg-dark',
};

const errorBox = document.getElementById('profileError');
const profileContent = document.getElementById('profileContent');
const upcomingAppointmentsBody = document.getElementById('upcomingAppointmentsBody');
const pastAppointmentsBody = document.getElementById('pastAppointmentsBody');

function showError(message) {
  errorBox.textContent = message;
  errorBox.classList.remove('d-none');
}

// appointment_date is a plain 'YYYY-MM-DD' calendar date with no time-of-day meaning —
// format it in UTC so it never shifts a day depending on the viewer's own timezone.
function formatDate(dateString) {
  return new Date(dateString).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

function formatTime(timeString) {
  return timeString.slice(0, 5);
}

// created_at is a real timestamp (not a pure calendar date), so the
// viewer's own local timezone is the correct, meaningful one to show it in.
function formatRegisteredDate(dateString) {
  return new Date(dateString).toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function renderAppointmentRows(tbody, appointments, emptyMessage) {
  if (appointments.length === 0) {
    tbody.innerHTML = `<tr><td colspan="4" class="text-center text-muted py-4">${emptyMessage}</td></tr>`;
    return;
  }

  tbody.innerHTML = appointments
    .map((appointment) => `
      <tr>
        <td>${formatDate(appointment.appointment_date)}</td>
        <td>${formatTime(appointment.appointment_time)}</td>
        <td>${appointment.visit_reason ? escapeHtml(appointment.visit_reason) : '—'}</td>
        <td><span class="badge ${STATUS_BADGE_CLASS[appointment.status] || 'bg-secondary'}">${escapeHtml(appointment.status)}</span></td>
      </tr>
    `)
    .join('');
}

function renderProfile({ patient, upcomingAppointments, pastAppointments }) {
  document.getElementById('patientName').textContent = `${patient.first_name} ${patient.last_name}`;
  document.getElementById('patientMrn').textContent = patient.medical_record_number;
  document.getElementById('patientPhone').textContent = patient.phone;
  document.getElementById('patientEmail').textContent = patient.email || '—';
  document.getElementById('patientAge').textContent = patient.age;
  document.getElementById('patientGender').textContent = patient.gender;
  document.getElementById('patientRegistered').textContent = formatRegisteredDate(patient.created_at);

  renderAppointmentRows(upcomingAppointmentsBody, upcomingAppointments, 'No upcoming appointments.');
  renderAppointmentRows(pastAppointmentsBody, pastAppointments, 'No past appointments.');

  profileContent.classList.remove('d-none');
}

async function loadProfile() {
  const patientId = new URLSearchParams(window.location.search).get('id');

  if (!patientId) {
    showError('No patient specified.');
    return;
  }

  try {
    const { data } = await adminFetch(`/admin/patients/${patientId}`);
    renderProfile(data);
  } catch (error) {
    showError(error.message);
  }
}

// A patient's data-access request (nFADP): the API returns everything stored about them and logs the
// export; the browser saves it as a JSON file the clinic can hand over.
async function exportPatientData() {
  const patientId = new URLSearchParams(window.location.search).get('id');
  const button = document.getElementById('exportBtn');
  button.disabled = true;

  try {
    const { data } = await adminFetch(`/admin/patients/${patientId}/export`);
    const file = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = `patient-${data.patient.medical_record_number}-export.json`;
    link.click();
    // Later, not right away: some browsers (Safari) cancel a download whose URL is revoked during click().
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  } catch (error) {
    showError(error.message);
  } finally {
    button.disabled = false;
  }
}

document.getElementById('exportBtn').addEventListener('click', exportPatientData);

loadProfile();
