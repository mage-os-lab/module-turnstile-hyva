'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function flush() {
    for (let i = 0; i < 12; i++) {
        await Promise.resolve();
    }
}

function harness({config = {}, nativeApi = true, locked = false, foreignScript = false} = {}) {
    let now = 1000;
    let nextTimer = 0;
    const timers = new Map();
    const observers = new Set();
    const resizeObservers = new Set();
    const clock = {
        set(fn, ms, repeat = false) {
            const id = ++nextTimer;
            timers.set(id, {fn, at: now + ms, ms, repeat});
            return id;
        },
        clear(id) {
            timers.delete(id);
        },
        async tick(ms) {
            const end = now + ms;
            for (;;) {
                const next = [...timers].filter(([, timer]) => timer.at <= end)
                    .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
                if (!next) {
                    break;
                }
                const [id, timer] = next;
                now = timer.at;
                if (timer.repeat) {
                    timer.at += timer.ms;
                } else {
                    timers.delete(id);
                }
                timer.fn();
                await flush();
            }
            now = end;
            await flush();
        },
        pending: () => timers.size
    };
    class Observer {
        constructor(callback) {
            this.callback = callback;
            this.targets = new Map();
            this.records = [];
            this.queued = false;
            observers.add(this);
        }
        observe(target, options) {
            this.targets.set(target, options);
        }
        takeRecords() {
            return this.records.splice(0);
        }
        disconnect() {
            this.targets.clear();
            this.takeRecords();
        }
        enqueue(record) {
            this.records.push(record);
            if (this.queued) {
                return;
            }
            this.queued = true;
            queueMicrotask(() => {
                this.queued = false;
                const records = this.takeRecords();
                if (records.length) {
                    this.callback(records, this);
                }
            });
        }
    }
    class ResizeObserver {
        constructor(callback) {
            this.callback = callback;
            this.targets = new Set();
            resizeObservers.add(this);
        }
        observe(target) {
            this.targets.add(target);
        }
        disconnect() {
            this.targets.clear();
        }
    }
    function mutation(target, record) {
        for (const observer of observers) {
            const matches = [...observer.targets].some(([root, options]) => {
                let inside = target === root;
                for (let parent = target.parentElement; !inside && parent; parent = parent.parentElement) {
                    inside = options.subtree && parent === root;
                }
                return inside && (record.type === 'childList' ? options.childList
                    : options.attributes && (!options.attributeFilter || options.attributeFilter.includes(record.attributeName)));
            });
            if (matches) {
                observer.enqueue({...record, target});
            }
        }
    }
    class Event {
        constructor(type, init = {}) {
            this.type = type;
            Object.assign(this, init);
            this.defaultPrevented = false;
        }
        preventDefault() {
            this.defaultPrevented = true;
        }
    }
    class Element {
        constructor(tag) {
            this.tagName = tag;
            this.children = [];
            this.parentElement = null;
            this.attributes = new Map();
            this.dataset = {};
            this.events = new Map();
            this.nodeType = 1;
            this.sizeHidden = false;
            this.style = new Proxy({}, {set: (style, name, value) => {
                style[name] = value;
                mutation(this, {type: 'attributes', attributeName: 'style'});
                return true;
            }});
        }
        get isConnected() {
            return this === document.documentElement || Boolean(this.parentElement && this.parentElement.isConnected);
        }
        get form() {
            return this.closest('form');
        }
        get disabled() {
            return this.attributes.has('disabled');
        }
        set disabled(value) {
            if (value) {
                this.setAttribute('disabled', '');
            } else {
                this.removeAttribute('disabled');
            }
        }
        getClientRects() {
            for (let node = this; node; node = node.parentElement) {
                if (node.attributes.has('hidden') || node.style.display === 'none' || node.sizeHidden
                    || (node.attributes.get('class') || '').split(/\s+/).includes('hidden')) {
                    return [];
                }
            }
            return this.isConnected ? [{}] : [];
        }
        matches(selector) {
            if (selector === 'form') {
                return this.tagName === 'form';
            }
            if (selector === '[data-mageos-turnstile]') {
                return 'mageosTurnstile' in this.dataset;
            }
            const button = /^button\[(.+)\]$/.exec(selector);
            if (button) {
                return this.tagName === 'button' && this.attributes.has(button[1]);
            }
            if (selector.startsWith('script[src^=')) {
                return this.tagName === 'script' && this.src.startsWith('https://challenges.cloudflare.com/turnstile/v0/api.js');
            }
            throw Error(`Unimplemented selector: ${selector}`);
        }
        closest(selector) {
            for (let node = this; node; node = node.parentElement) {
                if (node.matches(selector)) {
                    return node;
                }
            }
            return null;
        }
        querySelectorAll(selector) {
            return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
        }
        querySelector(selector) {
            return this.querySelectorAll(selector)[0] || null;
        }
        appendChild(child) {
            child.remove();
            child.parentElement = this;
            this.children.push(child);
            mutation(this, {type: 'childList', addedNodes: [child], removedNodes: []});
            return child;
        }
        remove() {
            const parent = this.parentElement;
            if (!parent) {
                return;
            }
            parent.children = parent.children.filter(child => child !== this);
            this.parentElement = null;
            mutation(parent, {type: 'childList', addedNodes: [], removedNodes: [this]});
        }
        setAttribute(name, value) {
            this.attributes.set(name, value);
            mutation(this, {type: 'attributes', attributeName: name});
        }
        removeAttribute(name) {
            this.attributes.delete(name);
            mutation(this, {type: 'attributes', attributeName: name});
        }
        addEventListener(type, fn, options = {}) {
            const listeners = this.events.get(type) || [];
            listeners.push({fn, once: options.once});
            this.events.set(type, listeners);
        }
        dispatchEvent(event) {
            event.target ||= this;
            if (this !== document && this.isConnected) {
                document.dispatchEvent(event);
            }
            for (const listener of [...(this.events.get(event.type) || [])]) {
                listener.fn(event);
                if (listener.once) {
                    this.events.set(event.type, this.events.get(event.type).filter(item => item !== listener));
                }
            }
            return !event.defaultPrevented;
        }
    }
    const document = new Element('document');
    document.readyState = 'complete';
    document.createElement = tag => new Element(tag);
    document.documentElement = new Element('html');
    document.children.push(document.documentElement);
    document.head = document.documentElement.appendChild(new Element('head'));
    document.body = document.documentElement.appendChild(new Element('body'));
    const ancestor = document.body.appendChild(new Element('section'));
    const form = ancestor.appendChild(new Element('form'));
    const container = new Element('div');
    container.dataset.mageosTurnstile = JSON.stringify({sitekey: 'test-key', ...config});
    form.appendChild(container);
    const button = form.appendChild(new Element('button'));
    if (locked) {
        button.setAttribute('data-recaptcha-btn', '');
    }
    if (foreignScript) {
        const script = document.createElement('script');
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        document.head.appendChild(script);
    }
    const submissions = [];
    form.reportValidity = () => true;
    form.requestSubmit = (...args) => {
        submissions.push(args);
        form.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true, submitter: args[0] || null}));
    };
    const callbacks = [];
    const resets = [];
    const removals = [];
    const executions = [];
    const provider = {
        render(target, options) {
            callbacks.push(options);
            return callbacks.length;
        },
        reset(id) {
            resets.push(id);
        },
        remove(id) {
            removals.push(id);
        },
        execute(id) {
            executions.push(id);
        },
        isExpired: () => false
    };
    const window = nativeApi ? {turnstile: provider} : {};
    class FakeDate extends Date {
        static now() {
            return now;
        }
    }
    vm.runInNewContext(fs.readFileSync(path.resolve(__dirname, '../../../view/frontend/web/js/turnstile.js'), 'utf8'), {
        window, document, MutationObserver: Observer, ResizeObserver, Event, SubmitEvent: Event,
        Node: {ELEMENT_NODE: 1}, Date: FakeDate,
        setTimeout: (fn, ms) => clock.set(fn, ms), clearTimeout: clock.clear,
        setInterval: (fn, ms) => clock.set(fn, ms, true), clearInterval: clock.clear
    }, {filename: 'view/frontend/web/js/turnstile.js'});
    return {api: window.mageosTurnstile, window, document, form, container, ancestor, button,
        submissions, callbacks, provider, resets, removals, executions, clock, observers, resizeObservers,
        MutationObserver: Observer, Event,
        resize(target) {
            for (const observer of resizeObservers) {
                if (observer.targets.has(target)) {
                    observer.callback([{target}], observer);
                }
            }
        },
        solve(token = 'fresh') {
            callbacks.at(-1).callback(token);
        },
        request() {
            const result = {state: 'pending'};
            result.promise = window.mageosTurnstile.requestToken(form).then(
                () => {
                    result.state = 'resolved';
                },
                code => {
                    result.state = 'rejected';
                    result.code = code;
                }
            );
            return result;
        },
        fields: () => form.children.filter(child => child.tagName === 'input')};
}
module.exports = {harness, flush};
