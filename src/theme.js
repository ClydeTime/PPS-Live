(() => {
  const system = matchMedia('(prefers-color-scheme: dark)');
  const saved = localStorage.getItem('hg.theme');
  let mode = ['"light"', '"dark"', '"auto"'].includes(saved) ? JSON.parse(saved) : 'auto';
  function apply() {
    const theme = mode === 'auto' ? (system.matches ? 'dark' : 'light') : mode;
    document.documentElement.dataset.theme = theme;
    document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#121415' : '#fafbf8';
  }
  window.PPSTheme = {
    get mode() { return mode; },
    set(modeValue) {
      if (!['light', 'dark', 'auto'].includes(modeValue)) throw Error('未知主题');
      localStorage.setItem('hg.theme', JSON.stringify(modeValue));
      mode = modeValue;
      apply();
    }
  };
  system.addEventListener('change', apply);
  apply();
})();
