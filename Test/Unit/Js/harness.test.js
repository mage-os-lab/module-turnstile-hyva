'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {harness, flush} = require('./harness');

test('fake MutationObserver batches records in one microtask and supports draining and disconnect', async () => {
    const env = harness();
    const batches = [];
    const observer = new env.MutationObserver(records => batches.push(records));
    observer.observe(env.form, {attributes: true});
    env.form.setAttribute('class', 'one');
    env.form.setAttribute('hidden', '');
    assert.equal(batches.length, 0);
    await flush();
    assert.equal(batches.length, 1);
    assert.deepEqual(batches[0].map(record => record.attributeName), ['class', 'hidden']);
    env.form.removeAttribute('hidden');
    assert.equal(observer.takeRecords().length, 1);
    await flush();
    assert.equal(batches.length, 1);
    env.form.setAttribute('class', 'two');
    observer.disconnect();
    await flush();
    assert.equal(batches.length, 1);
    assert.equal(observer.targets.size, 0);
    assert.equal(observer.takeRecords().length, 0);
});

test('fake disabled property and attribute reflect in both directions', () => {
    const {button} = harness();
    button.disabled = true;
    assert.equal(button.attributes.has('disabled'), true);
    button.removeAttribute('disabled');
    assert.equal(button.disabled, false);
    button.setAttribute('disabled', '');
    assert.equal(button.disabled, true);
    button.disabled = false;
    assert.equal(button.attributes.has('disabled'), false);
});
