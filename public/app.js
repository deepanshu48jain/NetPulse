'use strict';

const printReport = document.querySelector('[data-print-report]');
if (printReport) {
  printReport.hidden = false;
  printReport.addEventListener('click', () => window.print());
}

const passwordToggle = document.querySelector('[data-password-toggle]');
if (passwordToggle) {
  const input = document.getElementById(passwordToggle.getAttribute('aria-controls'));
  passwordToggle.hidden = false;
  passwordToggle.addEventListener('click', () => {
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    passwordToggle.textContent = show ? 'Hide' : 'Show';
    passwordToggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });
}

const menu = document.querySelector('.nav-toggle');
if (menu) {
  const shell = menu.closest('.shell');
  const toggle = shell.querySelector('.rail-toggle');
  const preference = 'netpulse.sidebar.collapsed';
  function setCollapsed(collapsed) {
    shell.classList.toggle('sidebar-collapsed', collapsed);
    toggle.setAttribute('aria-expanded', String(!collapsed));
    toggle.setAttribute('aria-label', collapsed ? 'Expand sidebar' : 'Collapse sidebar');
  }
  function restoreSidebar() {
    try { setCollapsed(localStorage.getItem(preference) === 'true'); }
    catch { /* The sidebar still works when storage is unavailable. */ }
  }
  restoreSidebar();
  window.addEventListener('pageshow', restoreSidebar);
  toggle.hidden = false;
  toggle.addEventListener('click', () => {
    const collapsed = !shell.classList.contains('sidebar-collapsed');
    setCollapsed(collapsed);
    try { localStorage.setItem(preference, String(collapsed)); }
    catch { /* Keep this page's selection in memory. */ }
  });
  const navigation = document.getElementById(menu.getAttribute('aria-controls'));
  const compact = window.matchMedia('(max-width: 900px)');
  function setMenu(open) {
    navigation.hidden = !open;
    menu.setAttribute('aria-expanded', String(open));
  }
  menu.hidden = false;
  setMenu(!compact.matches);
  compact.addEventListener('change', () => setMenu(!compact.matches));
  menu.addEventListener('click', () => setMenu(navigation.hidden));
  navigation.addEventListener('keydown', event => {
    if (compact.matches && event.key === 'Escape') {
      setMenu(false);
      menu.focus();
    }
  });
}

const clock = document.querySelector('[data-current-time]');
if (clock) {
  const formatter = new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'medium', hourCycle: 'h23'
  });
  const updateClock = () => {
    const now = new Date();
    clock.dateTime = now.toISOString();
    clock.textContent = formatter.format(now) + ' IST';
  };
  updateClock();
  window.setInterval(updateClock, 1000);
}

const filters = document.querySelector('[data-directory-filters]');
if (filters) {
  const search = document.getElementById('user-search');
  const role = document.getElementById('role-filter');
  const status = document.getElementById('status-filter');
  const rows = Array.from(document.querySelectorAll('.users-table tbody tr'));
  const empty = document.getElementById('no-matches');
  const resultCount = document.getElementById('result-count');
  function filterUsers() {
    const query = search.value.trim().toLowerCase();
    let visible = 0;
    for (const row of rows) {
      const matches = row.dataset.search.toLowerCase().includes(query)
        && (!role.value || role.value === row.dataset.role)
        && (!status.value || status.value === row.dataset.status);
      row.hidden = !matches;
      if (matches) visible++;
    }
    empty.hidden = visible !== 0;
    resultCount.textContent = visible + (visible === 1 ? ' matching user' : ' matching users');
  }
  filters.hidden = false;
  search.addEventListener('input', filterUsers);
  role.addEventListener('change', filterUsers);
  status.addEventListener('change', filterUsers);
  document.getElementById('clear-filters').addEventListener('click', () => {
    search.value = role.value = status.value = '';
    filterUsers();
    search.focus();
  });
}

document.addEventListener('submit', event => {
  const form = event.target;
  if (form.dataset.removeUser && !window.confirm('Delete ' + form.dataset.removeUser + '? This account will no longer be able to sign in.')) {
    event.preventDefault();
    return;
  }
  const button = event.submitter;
  if (button?.dataset.busyLabel) {
    const label = document.createElement('span');
    label.textContent = button.dataset.busyLabel;
    label.className = 'busy-label';
    button.append(label);
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
  }
});

window.addEventListener('pageshow', () => {
  for (const button of document.querySelectorAll('button[aria-busy="true"]')) {
    button.querySelector('.busy-label')?.remove();
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
});
