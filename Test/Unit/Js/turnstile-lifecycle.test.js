'use strict';
const assert = require('node:assert/strict');
const {test} = require('node:test');
const {harness, flush} = require('./harness');

async function waiting(options) {
    const env = harness(options);
    const request = env.request();
    await flush();
    return {...env, request};
}
function rejected(request, code) {
    assert.equal(request.state, 'rejected');
    assert.equal(request.code, code);
}

test('token is handed over once before deferred field cleanup', async () => {
    const env = await waiting({config: {field: 'custom-token'}});
    env.solve('single-use');
    await env.request.promise;
    observersReleased(env);
    assert.equal(env.request.state, 'resolved');
    assert.equal(env.api.takeToken(env.form), true);
    assert.equal(env.fields().length, 1);
    assert.equal(env.fields()[0].name, 'custom-token');
    assert.equal(env.fields()[0].value, 'single-use');
    assert.equal(env.api.takeToken(env.form), false);
    assert.equal(env.fields().length, 1);
    await env.clock.tick(0);
    assert.equal(env.fields().length, 0);
    assert.deepEqual(env.resets, [1]);
    assert.equal(env.clock.pending(), 0);
});

test('stale token is refused after the maximum age even when provider says unexpired', async () => {
    const env = await waiting();
    env.solve();
    await env.request.promise;
    observersReleased(env);
    await env.clock.tick(270000);
    await env.clock.tick(1);
    assert.equal(env.api.takeToken(env.form), false);
    assert.equal(env.fields().length, 0);
    assert.deepEqual(env.resets, [1]);
    const retry = env.api.requestToken(env.form);
    let settled = false;
    retry.then(() => { settled = true; });
    await flush();
    assert.equal(settled, false);
    env.solve('replacement');
    await retry;
});

test('provider-expired token is refused and reset', async () => {
    const env = await waiting();
    env.solve();
    await env.request.promise;
    observersReleased(env);
    env.provider.isExpired = () => true;
    assert.equal(env.api.takeToken(env.form), false);
    assert.equal(env.fields().length, 0);
    assert.deepEqual(env.resets, [1]);
});

test('held submit resumes only after token arrival with the original submitter', async () => {
    const env = harness();
    env.document.dispatchEvent({type: 'submit', target: env.form, submitter: env.button});
    const request = env.request();
    request.promise.then(() => env.api.resume(env.form));
    await flush();
    assert.equal(env.api.requestToken(env.form), null);
    // A second submit while held must not replace the first submitter.
    env.document.dispatchEvent({type: 'submit', target: env.form, submitter: null});
    assert.equal(env.submissions.length, 0);
    env.solve(); await flush();
    assert.deepEqual(env.submissions, [[env.button]]);
    observersReleased(env);
    assert.equal(env.api.takeToken(env.form), true);
    assert.equal(env.fields()[0].name, 'g-recaptcha-response');
});

test('body class change preserves a visible waiting form', async () => {
    const env = await waiting();
    env.document.body.setAttribute('class', 'menu-open');
    await flush();
    assert.equal(env.request.state, 'pending');
    assert.deepEqual(env.resets, []);
    env.solve();
    await env.request.promise;
    observersReleased(env);
    assert.equal(env.request.state, 'resolved');
});

test('hiding an ancestor cancels a waiting request with cancelled', async () => {
    const env = await waiting();
    env.ancestor.setAttribute('hidden', '');
    await flush();
    rejected(env.request, 'cancelled');
    await env.request.promise;
    observersReleased(env);
    assert.deepEqual(env.resets, [1]);
    env.api.resume(env.form);
    assert.equal(env.submissions.length, 0);
    assert.equal(env.clock.pending(), 0);
});

test('removed container drops its pending request and provider widget', async () => {
    const env = await waiting();
    const oldCallback = env.callbacks[0];
    env.container.remove();
    await env.request.promise;
    observersReleased(env);
    rejected(env.request, 'cancelled');
    assert.deepEqual(env.removals, [1]);
    assert.equal(env.clock.pending(), 0);
    assert.equal(env.api.takeToken(env.form), false);
    env.form.appendChild(env.container);
    const retry = env.api.requestToken(env.form);
    await flush();
    oldCallback.callback('removed-widget-token');
    assert.equal(env.api.takeToken(env.form), false);
    env.solve('replacement');
    await retry;
    assert.equal(env.api.takeToken(env.form), true);
    assert.equal(env.fields()[0].value, 'replacement');
});

for (const [callback, code] of [
    ['error-callback', 'failed'], ['unsupported-callback', 'unsupported'],
    ['expired-callback', 'expired'], ['timeout-callback', 'expired']
]) {
    test(`${callback} ends a waiting request with ${code}`, async () => {
        const env = await waiting();
        assert.equal(env.callbacks[0][callback](), callback === 'error-callback' ? true : undefined);
        await env.request.promise;
        observersReleased(env);
        rejected(env.request, code);
        assert.equal(env.clock.pending(), 0);
        assert.equal(env.api.takeToken(env.form), false);
        const retry = env.api.requestToken(env.form);
        if (code === 'unsupported') {
            await assert.rejects(retry, error => error === 'unsupported');
        } else {
            await flush();
            env.solve();
            await retry;
        }
    });
}

test('token deadline ends the wait with timeout at 120 seconds', async () => {
    const env = await waiting();
    await env.clock.tick(119999);
    assert.equal(env.request.state, 'pending');
    await env.clock.tick(1);
    rejected(env.request, 'timeout');
    observersReleased(env);
    assert.deepEqual(env.resets, [1]);
    assert.equal(env.clock.pending(), 0);
});

for (const failure of ['download error', 'API deadline', 'removed script']) {
    test(`${failure} ends the wait with unavailable`, async () => {
        const env = await waiting({nativeApi: false});
        const script = env.document.head.children[0];
        if (failure === 'download error') { script.dispatchEvent({type: 'error'}); }
        if (failure === 'removed script') { script.remove(); }
        if (failure === 'API deadline') {
            await env.clock.tick(19999);
            assert.equal(env.request.state, 'pending');
            await env.clock.tick(1);
        }
        await env.request.promise;
        observersReleased(env);
        rejected(env.request, 'unavailable');
        assert.equal(env.clock.pending(), 0);
    });
}

test('missing sitekey ends the wait with misconfigured', async () => {
    const env = await waiting({config: {sitekey: ''}});
    await env.request.promise;
    observersReleased(env);
    rejected(env.request, 'misconfigured');
    assert.equal(env.callbacks.length, 0);
    assert.equal(env.clock.pending(), 0);
});

test('form without a container rejects with misconfigured', async () => {
    const env = harness();
    env.container.remove();
    await assert.rejects(env.api.requestToken(env.form), error => error === 'misconfigured');
    assert.equal(env.api.takeToken(env.form), false);
});

test('throwing execute call ends the wait with failed', async () => {
    const env = harness({config: {execution: 'execute'}});
    env.provider.execute = () => { throw Error('provider failed'); };
    const request = env.request();
    await flush();
    rejected(request, 'failed');
    await request.promise;
    observersReleased(env);
    assert.equal(env.clock.pending(), 0);
});

test('late API arrival renders and completes the held request', async () => {
    const env = await waiting({nativeApi: false});
    env.window.turnstile = env.provider;
    env.document.head.children[0].dispatchEvent({type: 'load'});
    await flush();
    assert.equal(env.callbacks.length, 1);
    env.solve();
    await env.request.promise;
    observersReleased(env);
    assert.equal(env.request.state, 'resolved');
    assert.equal(env.clock.pending(), 0);
});

function observersReleased(env) {
    for (const observer of [...env.observers].slice(1)) {
        assert.equal(observer.targets.size, 0, 'request mutation observer disconnected');
    }
    for (const observer of env.resizeObservers) {
        assert.equal(observer.targets.size, 0, 'request resize observer disconnected');
    }
}

test('token exactly 270000 ms old is accepted', async () => {
    const env = await waiting();
    env.solve('boundary');
    await env.request.promise;
    await env.clock.tick(270000);
    assert.equal(env.api.takeToken(env.form), true);
    assert.equal(env.fields()[0].value, 'boundary');
    assert.deepEqual(env.resets, []);
    observersReleased(env);
});

test('moving a container within one task keeps the widget and pending request', async () => {
    const env = await waiting();
    const wrapper = env.document.createElement('div');
    env.form.appendChild(wrapper);
    wrapper.appendChild(env.container);
    assert.equal(env.form.children.includes(env.container), false);
    assert.equal(env.container.parentElement, wrapper);
    await flush();
    assert.equal(env.request.state, 'pending');
    assert.deepEqual(env.removals, []);
    assert.equal(env.callbacks.length, 1);
    env.solve('moved');
    await env.request.promise;
    assert.equal(env.api.takeToken(env.form), true);
    assert.equal(env.fields()[0].value, 'moved');
    observersReleased(env);
});

// Model the form consumer: intercept once, acquire, then resume through the same submit handler.
function heldSubmit(env) {
    let posts = 0;
    let intercepted = 0;
    const errors = [];
    env.form.addEventListener('submit', event => {
        if (env.api.takeToken(env.form)) {
            posts++;
            return;
        }
        event.preventDefault();
        intercepted++;
        const request = env.api.requestToken(env.form);
        if (request) {
            request.then(() => env.api.resume(env.form), code => errors.push(code));
        }
    });
    env.form.dispatchEvent(new env.Event('submit', {submitter: env.button}));
    return {posts: () => posts, intercepted: () => intercepted, errors};
}

test('execute mode calls execute once with widget id and completes the held submit', async () => {
    const env = harness({config: {execution: 'execute'}});
    const submit = heldSubmit(env);
    await flush();
    assert.deepEqual(env.executions, [1]);
    assert.deepEqual(env.resets, [1]);
    assert.equal(submit.posts(), 0);
    env.solve('executed');
    await flush();
    assert.deepEqual(env.executions, [1]);
    assert.deepEqual(env.submissions, [[env.button]]);
    assert.equal(submit.posts(), 1);
    assert.equal(submit.intercepted(), 1);
    assert.deepEqual(submit.errors, []);
    assert.equal(env.fields()[0].value, 'executed');
    observersReleased(env);
});

async function idle() {
    const env = harness();
    env.document.dispatchEvent({type: 'focusin', target: env.button});
    await flush();
    assert.equal(env.callbacks.length, 1);
    return env;
}

test('idle provider error is reported once at the next submit', async () => {
    const env = await idle();
    env.callbacks[0]['error-callback']();
    const request = env.request();
    await flush();
    rejected(request, 'failed');
    await request.promise;
    assert.deepEqual(env.resets, [1]);
    observersReleased(env);
    const retry = env.request();
    await flush();
    assert.equal(retry.state, 'pending');
    env.solve();
    await retry.promise;
    assert.equal(retry.state, 'resolved');
    observersReleased(env);
});

test('later idle token clears a stored provider error', async () => {
    const env = await idle();
    env.callbacks[0]['error-callback']();
    env.solve('recovered');
    const request = env.request();
    await request.promise;
    assert.equal(request.state, 'resolved');
    assert.equal(env.api.takeToken(env.form), true);
    assert.equal(env.fields()[0].value, 'recovered');
    assert.deepEqual(env.resets, []);
    observersReleased(env);
});

test('idle expiry discards an unused token and resets the widget', async () => {
    const env = await idle();
    env.solve('unused');
    env.callbacks[0]['expired-callback']();
    assert.equal(env.api.takeToken(env.form), false);
    assert.deepEqual(env.resets, [1]);
    assert.equal(env.fields().length, 0);
});

test('button lock is claimed before rendering and unlocked after rendering', async () => {
    const env = harness({locked: true, nativeApi: false});
    assert.equal(env.button.attributes.has('data-recaptcha-btn'), false);
    assert.equal(env.button.attributes.has('data-mageos-turnstile-btn'), true);
    assert.equal(env.button.disabled, true);
    assert.equal(env.button.attributes.has('disabled'), true);
    env.window.turnstile = env.provider;
    env.document.head.children[0].dispatchEvent({type: 'load'});
    await flush();
    assert.equal(env.callbacks.length, 1);
    assert.equal(env.button.disabled, false);
    assert.equal(env.button.attributes.has('disabled'), false);
});

for (const hide of ['class', 'style', 'size']) {
    test(`hiding by ${hide} cancels and disconnects request observers`, async () => {
        const env = await waiting();
        assert.equal(env.resizeObservers.size, 1);
        assert.ok([...env.resizeObservers][0].targets.has(env.form));
        if (hide === 'class') {
            env.ancestor.setAttribute('class', 'popup hidden');
        } else if (hide === 'style') {
            env.ancestor.style.display = 'none';
        } else {
            env.form.sizeHidden = true;
            env.resize(env.form);
        }
        await flush();
        rejected(env.request, 'cancelled');
        await env.request.promise;
        assert.deepEqual(env.resets, [1]);
        assert.equal(env.clock.pending(), 0);
        observersReleased(env);
    });
}

for (const change of ['detached', 'replaced', 'moved']) {
    test(`resume drops a ${change} submitter and completes one submit`, async () => {
        const env = harness();
        const submit = heldSubmit(env);
        await flush();
        if (change === 'moved') {
            const other = env.document.body.appendChild(env.document.createElement('form'));
            other.appendChild(env.button);
        } else {
            env.button.remove();
            if (change === 'replaced') {
                env.form.appendChild(env.document.createElement('button'));
            }
        }
        env.solve();
        await flush();
        assert.deepEqual(env.submissions, [[]]);
        assert.equal(submit.posts(), 1);
        assert.equal(submit.intercepted(), 1);
        assert.deepEqual(submit.errors, []);
        observersReleased(env);
    });
}

test('resume fallback dispatches one submit with original submitter and checks validity', async () => {
    const env = harness();
    delete env.form.requestSubmit;
    let validations = 0;
    env.form.reportValidity = () => {
        validations++;
        return true;
    };
    const seen = [];
    env.form.addEventListener('submit', event => seen.push(event));
    const submit = heldSubmit(env);
    await flush();
    env.solve();
    await flush();
    assert.equal(validations, 1);
    assert.equal(seen.length, 2);
    assert.equal(seen[1].submitter, env.button);
    assert.equal(seen[1].bubbles, true);
    assert.equal(seen[1].cancelable, true);
    assert.equal(submit.posts(), 1);
    assert.equal(submit.intercepted(), 1);
    assert.deepEqual(submit.errors, []);
    observersReleased(env);
});

test('resume fallback refuses an invalid form', async () => {
    const env = await waiting();
    delete env.form.requestSubmit;
    env.form.reportValidity = () => false;
    let submits = 0;
    env.form.addEventListener('submit', () => { submits++; });
    env.solve();
    await env.request.promise;
    env.api.resume(env.form);
    assert.equal(submits, 0);
});

test('existing foreign api.js tag is reused without injecting a duplicate', async () => {
    const env = harness({nativeApi: false, foreignScript: true});
    const foreign = env.document.head.children[0];
    const request = env.request();
    await flush();
    assert.deepEqual(env.document.head.children, [foreign]);
    assert.equal(request.state, 'pending');
    env.window.turnstile = env.provider;
    foreign.dispatchEvent({type: 'load'});
    await flush();
    env.solve();
    await request.promise;
    assert.equal(request.state, 'resolved');
    assert.equal(env.clock.pending(), 0);
    observersReleased(env);
});

test('render passes the form action to the provider', async () => {
    const env = await waiting({config: {action: 'contact'}});
    assert.equal(env.callbacks[0].action, 'contact');
});

test('container added after init is set up and renders on load', async () => {
    const env = harness();
    const form = env.document.body.appendChild(env.document.createElement('form'));
    const container = env.document.createElement('div');
    container.dataset.mageosTurnstile = JSON.stringify({sitekey: 'dynamic', appearance: 'always'});
    form.appendChild(container);
    await flush();
    assert.equal(env.callbacks.length, 1);
    assert.equal(env.callbacks[0].sitekey, 'dynamic');
    env.solve('dynamic-token');
    assert.equal(env.api.takeToken(form), true);
    assert.equal(form.children.at(-1).value, 'dynamic-token');
});
