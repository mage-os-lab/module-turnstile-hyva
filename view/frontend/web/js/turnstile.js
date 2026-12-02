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
    const SUBMISSION_LOCK_MS = 60000;
    const CONTAINER_SELECTOR = '[data-mageos-turnstile]';
    // Hyvä's Google loader enables every button[data-recaptcha-btn] once Google's api.js loads.
    const GOOGLE_LOCK_ATTRIBUTE = 'data-recaptcha-btn';
    const LOCK_ATTRIBUTE = 'data-mageos-turnstile-btn';
    const INTERACTION_EVENTS = ['focusin', 'input', 'pointerdown'];

    const widgets = new Map();
    const submissions = new Map();
    const ignore = () => {};

    const api = {ready: null, resolve: null, script: null, failure: null, poll: null};

    window[ONLOAD_CALLBACK] = () => api.resolve && api.resolve(window.turnstile);

    const startScript = () => {
        let rejectFailure;
        api.failure = new Promise((resolve, reject) => {
            rejectFailure = reject;
        });
        api.failure.catch(ignore);
        const script = document.createElement('script');
        script.src = `${API_URL}?render=explicit&onload=${ONLOAD_CALLBACK}`;
        script.addEventListener('error', () => {
            script.remove();
            api.script = null;
            rejectFailure('unavailable');
        });
        api.script = script;
        document.head.appendChild(script);
    };

    const waitForForeignApi = () => {
        api.poll = setInterval(() => {
            if (window.turnstile) {
                clearInterval(api.poll);
                api.resolve(window.turnstile);
            }
        }, 100);
    };

    /**
     * One loading attempt for the whole page. A slow api.js keeps its promise, so a late load still
     * completes it; only a failed download allows a new script element.
     */
    const loadApi = () => {
        if (!api.ready) {
            api.ready = new Promise((resolve) => {
                api.resolve = resolve;
            });
        }
        if (window.turnstile) {
            api.resolve(window.turnstile);
        } else if (!api.script && !api.poll) {
            const foreign = document.querySelector('script[src^="' + API_URL + '"]');
            if (foreign) {
                api.script = foreign;
                waitForForeignApi();
            } else {
                startScript();
            }
        }
        return api.failure ? Promise.race([api.ready, api.failure]) : api.ready;
    };

    const withDeadline = (promise, ms, code) => {
        let timer;
        const deadline = new Promise((resolve, reject) => {
            timer = setTimeout(() => reject(code), ms);
        });
        return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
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
                request: null,
                submitting: false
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
            return;
        }
        widget.request = null;
        clearTimeout(request.timer);
        if (error) {
            request.reject(error);
        } else {
            request.resolve();
        }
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
        const expired = Date.now() - widget.tokenAt > TOKEN_MAX_AGE_MS
            || (window.turnstile && typeof window.turnstile.isExpired === 'function'
                && window.turnstile.isExpired(widget.id));
        if (expired) {
            reset(widget);
            return false;
        }
        return true;
    };

    const onExpired = (widget) => {
        reset(widget);
        finishRequest(widget, 'expired');
    };

    const render = (container) => {
        const widget = getWidget(container);
        if (widget.rendering) {
            return widget.rendering;
        }
        widget.rendering = withDeadline(loadApi(), API_DEADLINE_MS, 'unavailable').then((turnstile) => {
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
                    widget.token = token;
                    widget.tokenAt = Date.now();
                    widget.error = '';
                    finishRequest(widget);
                },
                'error-callback': () => {
                    widget.token = '';
                    widget.error = 'failed';
                    finishRequest(widget, 'failed');
                    return true;
                },
                'unsupported-callback': () => {
                    widget.token = '';
                    widget.error = 'unsupported';
                    finishRequest(widget, 'unsupported');
                },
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

    const releaseSubmission = (token) => {
        const submission = submissions.get(token);
        if (submission) {
            submissions.delete(token);
            clearTimeout(submission.timer);
            submission.widget.submitting = false;
        }
    };

    const tokenInBody = (body) => {
        for (const token of submissions.keys()) {
            if (typeof body === 'string' && body.includes(token)) {
                return token;
            }
            if ((body instanceof FormData || body instanceof URLSearchParams)
                && Array.from(body.values()).includes(token)) {
                return token;
            }
        }
        return null;
    };

    /**
     * Release a form's submission lock when the AJAX request carrying its token settles
     * (Hyvä's authentication popup and cart coupon form post with fetch, not a page load).
     */
    const watchFetch = () => {
        const nativeFetch = window.fetch;
        if (typeof nativeFetch !== 'function' || nativeFetch.mageosTurnstile) {
            return;
        }
        const watchedFetch = (input, init) => {
            const result = nativeFetch.call(window, input, init);
            const token = submissions.size > 0 && init && init.body ? tokenInBody(init.body) : null;
            if (token) {
                result.then(() => releaseSubmission(token), () => releaseSubmission(token));
            }
            return result;
        };
        watchedFetch.mageosTurnstile = true;
        window.fetch = watchedFetch;
    };

    const holdSubmission = (widget, token) => {
        widget.submitting = true;
        submissions.set(token, {widget, timer: setTimeout(() => releaseSubmission(token), SUBMISSION_LOCK_MS)});
        watchFetch();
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

    const onMutation = (mutations) => {
        let removed = false;
        mutations.forEach((mutation) => {
            removed = removed || mutation.removedNodes.length > 0;
            mutation.addedNodes.forEach((node) => {
                if (node.nodeType !== Node.ELEMENT_NODE) {
                    return;
                }
                const added = node.matches(CONTAINER_SELECTOR)
                    ? [node]
                    : Array.from(node.querySelectorAll(CONTAINER_SELECTOR));
                added.filter((container) => !widgets.has(container)).forEach(setUp);
            });
        });
        if (removed) {
            Array.from(widgets.values()).filter((widget) => !widget.container.isConnected).forEach(destroy);
        }
    };

    window.mageosTurnstile = {
        /**
         * Put the widget's current token into the form's token field. The token is single-use: the field
         * is removed and the widget reset right after the synchronous submit, and the form stays locked
         * until the request carrying the token settles.
         */
        takeToken(form) {
            const widget = widgets.get(findContainer(form));
            if (!widget || widget.submitting || !hasFreshToken(widget)) {
                return false;
            }
            const token = widget.token;
            const field = document.createElement('input');
            field.type = 'hidden';
            field.name = widget.config.field || 'g-recaptcha-response';
            field.value = token;
            form.appendChild(field);
            widget.token = '';
            holdSubmission(widget, token);
            setTimeout(() => {
                field.remove();
                reset(widget);
            }, 0);
            return true;
        },

        /**
         * Resolve once the form's widget has a usable token, reject with an error code, or return null
         * while the form already waits for a token or a submission is in flight.
         */
        requestToken(form) {
            const container = findContainer(form);
            if (!container) {
                return Promise.reject('misconfigured');
            }
            claimButtons(container);
            const widget = getWidget(container);
            if (widget.request || widget.submitting) {
                return null;
            }
            const pending = new Promise((resolve, reject) => {
                widget.request = {
                    resolve,
                    reject,
                    timer: setTimeout(() => {
                        reset(widget);
                        finishRequest(widget, 'timeout');
                    }, TOKEN_DEADLINE_MS)
                };
            });
            render(container).then(() => {
                if (!widget.request) {
                    return;
                }
                if (widget.error) {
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
            }, (error) => finishRequest(widget, error));
            return pending;
        },

        /**
         * Submit the form again after a token arrived, unless the shopper left it (closed popup,
         * replaced markup); requestSubmit() re-runs the browser's constraint validation.
         */
        resume(form) {
            if (!form.isConnected || !isVisible(form)) {
                return;
            }
            if (typeof form.requestSubmit === 'function') {
                form.requestSubmit();
            } else {
                form.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true}));
            }
        }
    };

    INTERACTION_EVENTS.forEach((type) => document.addEventListener(type, onInteraction, true));
    window.addEventListener('pageshow', (event) => {
        if (event.persisted) {
            Array.from(submissions.keys()).forEach(releaseSubmission);
        }
    });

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
