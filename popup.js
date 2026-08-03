const DEFAULTS = {
  'hide-sidebar': true,
  'hide-stories': false,
  'hide-suggested': true,
  'hide-reels': false,
  wide: true,
  viewer: true,
  grid: true,
  videos: true,
  naming: 'shortcode',
  feedWidth: 680,
};

const rows = [...document.querySelectorAll('.row')];
const slider = document.getElementById('feedWidth');
const readout = document.querySelector('output');

function paint(row, on) {
  row.setAttribute('aria-pressed', String(on));
  row.querySelector('.state').textContent = on ? '[ON ]' : '[   ]';
}

const namingBtns = [...document.querySelectorAll('[data-naming]')];

function paintNaming(value) {
  namingBtns.forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.naming === value))
  );
}

chrome.storage.sync.get(DEFAULTS, (cfg) => {
  rows.forEach((row) => paint(row, !!cfg[row.dataset.key]));
  paintNaming(cfg.naming);
  slider.value = cfg.feedWidth;
  readout.textContent = `${cfg.feedWidth}px`;
});

namingBtns.forEach((b) => {
  b.addEventListener('click', () => {
    paintNaming(b.dataset.naming);
    chrome.storage.sync.set({ naming: b.dataset.naming });
  });
});

rows.forEach((row) => {
  row.addEventListener('click', () => {
    const on = row.getAttribute('aria-pressed') !== 'true';
    paint(row, on);
    chrome.storage.sync.set({ [row.dataset.key]: on });
  });
});

slider.addEventListener('input', () => {
  readout.textContent = `${slider.value}px`;
  chrome.storage.sync.set({ feedWidth: Number(slider.value) });
});
