(() => {
  const box = document.getElementById('availability');
  const body = document.getElementById('availability-body');
  async function loadAvailability() {
    const started = performance.now();
    try {
      const res = await fetch('/demo-site/api/availability', { headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`status ${res.status}`);
      const data = await res.json();
      if (typeof data.slots !== 'number') throw new Error('bad payload');
      const ms = Math.round(performance.now() - started);
      body.innerHTML = `<b>${data.slots} spots</b> left in this launch batch · checked in ${ms} ms`;
      box.classList.remove('error');
    } catch (err) {
      box.classList.add('error');
      body.innerHTML = `<b>We couldn't check availability.</b> Please try again in a moment.`;
    }
  }
  loadAvailability();
  const form = document.getElementById('waitlist-form');
  const note = document.getElementById('form-note');
  if (form) {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = document.getElementById('email');
      const email = input && input.value ? input.value.trim() : '';
      if (!/^\S+@\S+\.\S+$/.test(email)) {
        note.style.color = '#cf3d3d';
        note.textContent = 'Enter a valid email address.';
        return;
      }
      note.style.color = '#0e9a63';
      note.textContent = `You're on the list, ${email}. We'll be in touch.`;
      form.reset();
    });
  }
})();
