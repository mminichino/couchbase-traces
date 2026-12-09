// docusaurus-theme-openapi-docs ships CommonJS files. With the default
// sourceType Babel injects ESM `import` helpers into them, and webpack then
// treats the file as ESM, so `exports` is undefined in the browser.
module.exports = {
  presets: [require.resolve('@docusaurus/core/lib/babel/preset')],
  sourceType: 'unambiguous',
};
