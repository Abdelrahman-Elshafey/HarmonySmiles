const profileContent = document.getElementById('profileContent');
const upcomingAppointmentsBody = document.getElementById('upcomingAppointmentsBody');
const pastAppointmentsBody = document.getElementById('pastAppointmentsBody');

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
        <td>${visitDetails(appointment)}</td>
        <td>${statusBadge(appointment.status)}</td>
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

// S17: the id from the address bar goes into an API path, so accept digits only. Otherwise a link
// such as ?id=5/export would make the admin who opens it call (and audit-log) a different endpoint.
const requestedId = new URLSearchParams(window.location.search).get('id') ?? '';
const patientId = /^[1-9][0-9]*$/.test(requestedId) ? requestedId : null;

async function loadProfile() {
  if (!patientId) {
    showError('No valid patient specified.');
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
  if (!patientId) return;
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
