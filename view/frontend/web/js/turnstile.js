(() => {
    'use strict';

    if (window.mageosTurnstile) {
        return;
    }

    const API_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
    const ONLOAD_CALLBACK = 'mageosTurnstileOnload';
    const API_DEADLINE_MS = 20000;
    const TOKEN_DEADLINE_MS = 120000;
    // Cloudflare tokens are valid for 300 s; keep a margin for the request to reach siteverify.
    const TOKEN_MAX_AGE_MS = 270000;
    const CONTAINER_SELECTOR = '[data-mageos-turnstile]';
    // Hyvä's Google loader enables every button[data-recaptcha-btn] once Google's api.js loads.
    const GOOGLE_LOCK_ATTRIBUTE = 'data-recaptcha-btn';
    const LOCK_ATTRIBUTE = 'data-mageos-turnstile-btn';
    const INTERACTION_EVENTS = ['focusin', 'input', 'pointerdown'];

    const widgets = new Map();
    const submitters = new WeakMap();
    const ignore = () => {};

    const api = {script: null, poll: null, waiters: []};
    const abandonedScripts = new WeakSet();

    const settleApi = (error) => {
        const waiters = api.waiters.splice(0);
        waiters.forEach((waiter) => {
            clearTimeout(waiter.timer);
            if (error) {
                waiter.reject(error);
            } else {
                waiter.resolve(window.turnstile);
            }
        });
    };

    const stopPolling = () => {
        clearInterval(api.poll);
        api.poll = null;
    };

    const onApiFailure = (script) => {
        if (api.script !== script) {
            return;
        }
        stopPolling();
        abandonedScripts.add(script);
        api.script = null;
        settleApi('unavailable');
    };

    window[ONLOAD_CALLBACK] = () => {
        stopPolling();
        settleApi();
    };

    // Poll only while callers are waiting. Keep slow tags and their load listener for late success.
    const pollForApi = (script) => {
        if (api.poll) {
            return;
        }
        api.poll = setInterval(() => {
            if (!script.isConnected) {
                onApiFailure(script);
            } else if (window.turnstile) {
                window[ONLOAD_CALLBACK]();
            } else if (api.waiters.length === 0) {
                stopPolling();
            }
        }, 100);
    };

    const adoptScript = (script, foreign = false) => {
        api.script = script;
        script.addEventListener('error', () => onApiFailure(script), {once: true});
        script.addEventListener('load', () => {
            if (api.script === script && window.turnstile) {
                window[ONLOAD_CALLBACK]();
            }
        }, {once: true});
        pollForApi(script);
        if (foreign && window.performance && typeof window.performance.getEntriesByName === 'function') {
            const entries = window.performance.getEntriesByName(script.src, 'resource');
            const entry = entries[entries.length - 1];
            // Cross-origin failures may hide the status and sizes. A resource entry means the
            // download finished; allow queued execution before treating an absent API as failure.
            if (entry && (entry.responseStatus >= 400 || entry.transferSize === 0)) {
                setTimeout(() => {
                    if (api.script === script && !window.turnstile) {
                        stopPolling();
                        abandonedScripts.add(script);
                        script.remove();
                        api.script = null;
                        startScript();
                    }
                }, 100);
            }
        }
    };

    const findForeignScript = () => Array.from(document.querySelectorAll('script[src^="' + API_URL + '"]'))
        .find((script) => !abandonedScripts.has(script));

    const startScript = () => {
        const script = document.createElement('script');
        script.src = `${API_URL}?render=explicit&onload=${ONLOAD_CALLBACK}`;
        script.addEventListener('error', () => {
            script.remove();
            onApiFailure(script);
        });
        adoptScript(script);
        document.head.appendChild(script);
    };

    /**
     * One api.js per page. A slow script keeps its tag, so a late load still serves every later caller;
     * only a failed or removed script allows a new one. Each caller waits at most the deadline.
     */
    const loadApi = () => {
        if (window.turnstile) {
            stopPolling();
            settleApi();
            return Promise.resolve(window.turnstile);
        }
        if (api.script && !api.script.isConnected) {
            onApiFailure(api.script);
        }
        const waiting = new Promise((resolve, reject) => {
            const waiter = {resolve, reject};
            waiter.timer = setTimeout(() => {
                api.waiters = api.waiters.filter((item) => item !== waiter);
                reject('unavailable');
                if (api.waiters.length === 0) {
                    stopPolling();
                }
            }, API_DEADLINE_MS);
            api.waiters.push(waiter);
        });
        if (!api.script) {
            const foreign = findForeignScript();
            if (foreign) {
                adoptScript(foreign, true);
            } else {
                startScript();
            }
        } else {
            pollForApi(api.script);
        }
        return waiting;
    };

    const isVisible = (element) => element.getClientRects().length > 0;

    const findContainer = (form) => (form && form.querySelector ? form.querySelector(CONTAINER_SELECTOR) : null);

    const getWidget = (container) => {
        let widget = widgets.get(container);
        if (!widget) {
            let config = {};
            try {
                config = JSON.parse(container.dataset.mageosTurnstile || '{}');
            } catch (e) {
                config = {};
            }
            widget = {
                container,
                config,
                id: null,
                rendering: null,
                rendered: false,
                token: '',
                tokenAt: 0,
                error: '',
                request: null
            };
            widgets.set(container, widget);
        }
        return widget;
    };

    const formButtons = (container, attribute) => {
        const form = container.closest('form');
        return form ? Array.from(form.querySelectorAll(`button[${attribute}]`)) : [];
    };

    /**
     * Take the submit lock over from Hyvä's Google loader; the lock is restored in case Google's
     * api.js already loaded and enabled the button.
     */
    const claimButtons = (container) => {
        const widget = getWidget(container);
        formButtons(container, GOOGLE_LOCK_ATTRIBUTE).forEach((button) => {
            button.removeAttribute(GOOGLE_LOCK_ATTRIBUTE);
            button.setAttribute(LOCK_ATTRIBUTE, '');
            if (!widget.rendered) {
                button.disabled = true;
            }
        });
    };

    const unlockButtons = (container) => {
        formButtons(container, LOCK_ATTRIBUTE).forEach((button) => button.removeAttribute('disabled'));
    };

    const finishRequest = (widget, error) => {
        const request = widget.request;
        if (!request) {
            return false;
        }
        widget.request = null;
        clearTimeout(request.timer);
        if (request.cleanup) {
            request.cleanup();
        }
        if (error) {
            request.reject(error);
        } else {
            request.resolve();
        }
        return true;
    };

    const reset = (widget) => {
        widget.token = '';
        if (window.turnstile && widget.id !== null) {
            window.turnstile.reset(widget.id);
        }
    };

    const hasFreshToken = (widget) => {
        if (!widget.token) {
            return false;
        }
        if (Date.now() - widget.tokenAt > TOKEN_MAX_AGE_MS
            || (window.turnstile && typeof window.turnstile.isExpired === 'function'
                && window.turnstile.isExpired(widget.id))) {
            reset(widget);
            return false;
        }
        return true;
    };

    const onExpired = (widget) => {
        finishRequest(widget, 'expired');
        try {
            reset(widget);
        } catch (e) {
            onError(widget, 'failed');
        }
    };

    /**
     * An error the waiting submit already reported is not kept; only an error nobody waited for is
     * reported at the next submit. An unsupported browser stays unsupported.
     */
    const onError = (widget, error) => {
        widget.token = '';
        if (!finishRequest(widget, error) || error === 'unsupported') {
            widget.error = error;
        }
    };

    const render = (container) => {
        const widget = getWidget(container);
        if (widget.rendering) {
            return widget.rendering;
        }
        widget.rendering = loadApi().then((turnstile) => {
            const config = widget.config;
            if (!container.isConnected || widgets.get(container) !== widget) {
                throw 'cancelled';
            }
            if (!config.sitekey) {
                throw 'misconfigured';
            }
            const options = {
                sitekey: config.sitekey,
                theme: config.theme,
                size: config.size,
                appearance: config.appearance,
                language: config.language,
                execution: config.execution,
                'response-field': false,
                callback: (token) => {
                    if (widget.request && widget.request.abandoned()) {
                        cancelRequest(widget);
                        return;
                    }
                    widget.token = token;
                    widget.tokenAt = Date.now();
                    widget.error = '';
                    finishRequest(widget);
                },
                'error-callback': () => {
                    onError(widget, 'failed');
                    return true;
                },
                'unsupported-callback': () => onError(widget, 'unsupported'),
                'expired-callback': () => onExpired(widget),
                'timeout-callback': () => onExpired(widget)
            };
            if (config.action) {
                options.action = config.action;
            }
            widget.id = turnstile.render(container, options);
            widget.rendered = true;
            unlockButtons(container);
            return widget;
        });
        widget.rendering.catch(() => {
            widget.rendering = null;
        });
        return widget.rendering;
    };

    const shouldRenderOnLoad = (container) => {
        const config = getWidget(container).config;
        if (config.lazy || !isVisible(container)) {
            return false;
        }
        return config.appearance === 'always' || formButtons(container, LOCK_ATTRIBUTE).length > 0;
    };

    const setUp = (container) => {
        claimButtons(container);
        if (shouldRenderOnLoad(container)) {
            render(container).catch(ignore);
        }
    };

    const destroy = (widget) => {
        widgets.delete(widget.container);
        finishRequest(widget, 'cancelled');
        if (window.turnstile && widget.id !== null) {
            window.turnstile.remove(widget.id);
        }
        widget.id = null;
    };

    /**
     * Continue a pending request once the widget is rendered: report a kept error, hand over a fresh
     * token, or start execute mode. A throwing provider call ends the request at once.
     */
    const continueRequest = (widget, request) => {
        if (widget.request !== request) {
            return;
        }
        try {
            if (request.abandoned()) {
                cancelRequest(widget);
            } else if (widget.error) {
                const error = widget.error;
                if (error !== 'unsupported') {
                    widget.error = '';
                    reset(widget);
                }
                finishRequest(widget, error);
            } else if (hasFreshToken(widget)) {
                finishRequest(widget);
            } else if (widget.config.execution === 'execute') {
                window.turnstile.reset(widget.id);
                window.turnstile.execute(widget.id);
            }
        } catch (e) {
            finishRequest(widget, 'failed');
        }
    };

    const cancelRequest = (widget) => {
        finishRequest(widget, 'cancelled');
        try {
            reset(widget);
        } catch (e) {
            // Cancellation is silent; the next acquisition will report provider failures.
        }
    };

    /**
     * Treat visibility attributes on the form/ancestors as lifecycle boundaries, even if a popup
     * closes and reopens before observer delivery. This deliberately cancels on class/style changes
     * rather than guessing which theme-specific class hides a popup.
     */
    const watchAbandonment = (widget, form) => {
        const observer = new MutationObserver(() => cancelRequest(widget));
        for (let element = form; element; element = element.parentElement) {
            observer.observe(element, {
                attributes: true,
                attributeFilter: ['class', 'style', 'hidden', 'open', 'aria-hidden', 'inert']
            });
        }
        const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
            if (!form.isConnected || !isVisible(form)) {
                cancelRequest(widget);
            }
        }) : null;
        if (resize) {
            resize.observe(form);
        }
        widget.request.abandoned = () => observer.takeRecords().length > 0
            || !form.isConnected || !isVisible(form);
        widget.request.cleanup = () => {
            observer.disconnect();
            if (resize) {
                resize.disconnect();
            }
        };
    };

    const onInteraction = (event) => {
        const target = event.target;
        const form = target && (target.form || (target.closest && target.closest('form')));
        const container = findContainer(form);
        if (container) {
            claimButtons(container);
            render(container).catch(ignore);
        }
    };

    const onSubmit = (event) => {
        const container = findContainer(event.target);
        if (container && !getWidget(container).request) {
            submitters.set(event.target, event.submitter || null);
        }
    };

    const hasAddedAncestor = (node, roots) => {
        for (let parent = node.parentElement; parent; parent = parent.parentElement) {
            if (roots.has(parent)) {
                return true;
            }
        }
        return false;
    };

    const containersIn = (node) => {
        const containers = Array.from(node.querySelectorAll(CONTAINER_SELECTOR));
        if (node.matches(CONTAINER_SELECTOR)) {
            containers.unshift(node);
        }
        return containers;
    };

    const onMutation = (mutations) => {
        const added = new Set();
        const removed = new Set();
        mutations.forEach((mutation) => {
            mutation.addedNodes.forEach((node) => {
                if (node.nodeType === Node.ELEMENT_NODE) {
                    added.add(node);
                }
            });
            mutation.removedNodes.forEach((node) => {
                if (node.nodeType === Node.ELEMENT_NODE) {
                    removed.add(node);
                }
            });
        });
        if (api.script && !api.script.isConnected) {
            onApiFailure(api.script);
        }
        removed.forEach((node) => {
            if (node.isConnected || hasAddedAncestor(node, removed)) {
                return;
            }
            containersIn(node).forEach((container) => {
                const widget = widgets.get(container);
                if (widget && !container.isConnected) {
                    destroy(widget);
                }
            });
        });
        added.forEach((node) => {
            if (!node.isConnected || hasAddedAncestor(node, added)) {
                return;
            }
            containersIn(node).filter((container) => !widgets.has(container)).forEach(setUp);
        });
    };

    window.mageosTurnstile = {
        /**
         * Put the widget's current token into the form's token field. The token is single-use: the field
         * is removed and the widget reset right after the synchronous submit.
         */
        takeToken(form) {
            const widget = widgets.get(findContainer(form));
            if (!widget) {
                return false;
            }
            try {
                if (!hasFreshToken(widget)) {
                    return false;
                }
            } catch (e) {
                onError(widget, 'failed');
                return false;
            }
            const field = document.createElement('input');
            field.type = 'hidden';
            field.name = widget.config.field || 'g-recaptcha-response';
            field.value = widget.token;
            form.appendChild(field);
            widget.token = '';
            setTimeout(() => {
                field.remove();
                try {
                    reset(widget);
                } catch (e) {
                    onError(widget, 'failed');
                }
            }, 0);
            return true;
        },

        /**
         * Resolve once the form's widget has a usable token, reject with an error code, or return null
         * while the form already waits for a token.
         */
        requestToken(form) {
            const container = findContainer(form);
            if (!container) {
                return Promise.reject('misconfigured');
            }
            claimButtons(container);
            const widget = getWidget(container);
            if (widget.request) {
                return null;
            }
            const pending = new Promise((resolve, reject) => {
                widget.request = {
                    resolve,
                    reject,
                    timer: setTimeout(() => {
                        finishRequest(widget, 'timeout');
                        try {
                            reset(widget);
                        } catch (e) {
                            // The acquisition has already ended with its deadline message.
                        }
                    }, TOKEN_DEADLINE_MS)
                };
            });
            watchAbandonment(widget, form);
            const request = widget.request;
            render(container).then(() => continueRequest(widget, request), (error) => {
                if (widget.request === request) {
                    finishRequest(widget, error);
                }
            });
            return pending;
        },

        /**
         * Submit the form again after a token arrived, with the button that started the submit, unless
         * the shopper left the form (closed popup, replaced markup). Constraint validation runs again.
         */
        resume(form) {
            if (!form.isConnected || !isVisible(form)) {
                return;
            }
            const submitter = submitters.get(form);
            const ownSubmitter = submitter && submitter.isConnected && submitter.form === form ? submitter : null;
            if (typeof form.requestSubmit === 'function') {
                if (ownSubmitter) {
                    form.requestSubmit(ownSubmitter);
                } else {
                    form.requestSubmit();
                }
            } else if (form.noValidate || (ownSubmitter && ownSubmitter.formNoValidate) || form.reportValidity()) {
                const init = {bubbles: true, cancelable: true, submitter: ownSubmitter};
                const event = typeof SubmitEvent === 'function' ? new SubmitEvent('submit', init)
                    : new Event('submit', init);
                if (!('submitter' in event)) {
                    Object.defineProperty(event, 'submitter', {value: ownSubmitter});
                }
                form.dispatchEvent(event);
            }
        }
    };

    INTERACTION_EVENTS.forEach((type) => document.addEventListener(type, onInteraction, true));
    document.addEventListener('submit', onSubmit, true);

    const init = () => {
        document.querySelectorAll(CONTAINER_SELECTOR).forEach(setUp);
        new MutationObserver(onMutation).observe(document.documentElement, {childList: true, subtree: true});
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
