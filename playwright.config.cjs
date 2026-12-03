const { defineConfig } = require('@playwright/test');
module.exports = defineConfig({ testDir: './test/ui', timeout: 90000, workers: 1, reporter: 'list', use: { trace: 'retain-on-failure' } });
