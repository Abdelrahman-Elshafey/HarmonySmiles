// Shared by every logged-in admin page (dashboard, patients, patient-profile; not login): the session
// guard, escaping, the formatting helpers and logout, written once so the pages can't drift apart.
// Load it after admin-api.js and before the page's own script.

if (!getToken()) {
  window.location.href = './login.html';
}

// Every admin page has one error box, #pageError.
function showError(message) {
  const box = document.getElementById('pageError');
  box.textContent = message;
  box.classList.remove('d-none');
}

function hideError() {
  document.getElementById('pageError').classList.add('d-none');
}

function escapeHtml(value) {
  const div = document.createElement('div');
  div.textContent = value;
  return div.innerHTML;
}

const STATUS_BADGE_CLASS = {
  Pending: 'bg-warning text-dark',
  Confirmed: 'bg-success',
  Cancelled: 'bg-secondary',
  Completed: 'bg-primary',
  NoShow: 'bg-dark',
};

function statusBadge(status) {
  return `<span class="badge ${STATUS_BADGE_CLASS[status] || 'bg-secondary'}">${escapeHtml(status)}</span>`;
}

// appointment_date is a plain 'YYYY-MM-DD' calendar date. new Date('YYYY-MM-DD') reads it as UTC
// midnight, so format it in UTC too: it never shifts a day in the viewer's own time zone.
function formatDate(dateString) {
  return new Date(dateString).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function formatTime(timeString) {
  return timeString.slice(0, 5);
}

// created_at is a real instant, so the viewer's own time zone is the right one to show it in.
function formatRegisteredDate(dateString) {
  return new Date(dateString).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

// B24: the visit reason, with the patient's own notes under it: data the clinic collects should be
// visible to it. Both are text the patient typed, so both are escaped.
function visitDetails(appointment) {
  const reason = appointment.visit_reason ? escapeHtml(appointment.visit_reason) : '—';
  const notes = appointment.notes
    ? `<div class="appointment-notes small text-muted">${escapeHtml(appointment.notes)}</div>`
    : '';
  return reason + notes;
}

document.getElementById('logoutBtn').addEventListener('click', () => {
  clearToken();
  window.location.href = './login.html';
});
