(() => {
    'use strict';

    if (window.mageosTurnstile) {
        return;
    }

    const API_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=mageosTurnstileOnload';
    const API_TIMEOUT_MS = 20000;
    const CONTAINER_SELECTOR = '[data-mageos-turnstile]';
    // Hyvä's Google loader unlocks every button[data-recaptcha-btn] once Google's api.js loads.
    const GOOGLE_LOCK_ATTRIBUTE = 'data-recaptcha-btn';
    const LOCK_ATTRIBUTE = 'data-mageos-turnstile-btn';
    const INTERACTION_EVENTS = ['focusin', 'input', 'pointerdown'];

    const widgets = new WeakMap();
    let apiPromise = null;

    const loadApi = () => {
        if (apiPromise) {
            return apiPromise;
        }
        apiPromise = new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(new Error('unavailable')), API_TIMEOUT_MS);
            window.mageosTurnstileOnload = () => {
                clearTimeout(timer);
                resolve(window.turnstile);
            };
            const script = document.createElement('script');
            script.src = API_URL;
            script.addEventListener('error', () => {
                clearTimeout(timer);
                reject(new Error('unavailable'));
            });
            document.head.appendChild(script);
        });
        apiPromise.catch(() => {
            apiPromise = null;
        });
        return apiPromise;
    };

    const getWidget = (container) => {
        let widget = widgets.get(container);
        if (!widget) {
            let config = {};
            try {
                config = JSON.parse(container.dataset.mageosTurnstile || '{}');
            } catch (e) {
                config = {};
            }
            widget = {config, id: null, token: '', rendering: null, pending: null, waiters: [], executing: false};
            widgets.set(container, widget);
        }
        return widget;
    };

    const findContainer = (form) => (form && form.querySelector ? form.querySelector(CONTAINER_SELECTOR) : null);

    const lockedButtons = (container, attribute) => {
        const form = container.closest('form');
        return form ? Array.from(form.querySelectorAll(`button[${attribute}]`)) : [];
    };

    const claimButtons = (container) => {
        lockedButtons(container, GOOGLE_LOCK_ATTRIBUTE).forEach((button) => {
            button.removeAttribute(GOOGLE_LOCK_ATTRIBUTE);
            button.setAttribute(LOCK_ATTRIBUTE, '');
        });
    };

    const unlockButtons = (container) => {
        lockedButtons(container, LOCK_ATTRIBUTE).forEach((button) => button.removeAttribute('disabled'));
    };

    const settle = (widget, error) => {
        widget.executing = false;
        const waiters = widget.waiters.splice(0);
        waiters.forEach(({resolve, reject}) => (error ? reject(error) : resolve()));
    };

    const reset = (widget) => {
        widget.token = '';
        widget.executing = false;
        if (window.turnstile && widget.id !== null) {
            window.turnstile.reset(widget.id);
        }
    };

    const render = (container) => {
        const widget = getWidget(container);
        if (widget.rendering) {
            return widget.rendering;
        }
        widget.rendering = loadApi().then((turnstile) => {
            const config = widget.config;
            if (!config.sitekey) {
                throw new Error('misconfigured');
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
                    settle(widget);
                },
                'error-callback': () => {
                    widget.token = '';
                    settle(widget, new Error('failed'));
                    return true;
                },
                'expired-callback': () => reset(widget),
                'timeout-callback': () => reset(widget)
            };
            if (config.action) {
                options.action = config.action;
            }
            widget.id = turnstile.render(container, options);
            unlockButtons(container);
            return widget;
        });
        widget.rendering.catch(() => {
            widget.rendering = null;
        });
        return widget.rendering;
    };

    const isVisible = (element) => element.getClientRects().length > 0;

    const shouldRenderOnLoad = (container) => {
        const config = getWidget(container).config;
        if (config.lazy || !isVisible(container)) {
            return false;
        }
        return config.appearance === 'always' || lockedButtons(container, LOCK_ATTRIBUTE).length > 0;
    };

    const ignore = () => {};

    const onInteraction = (event) => {
        const target = event.target;
        const form = target && (target.form || (target.closest && target.closest('form')));
        const container = findContainer(form);
        if (container) {
            claimButtons(container);
            render(container).catch(ignore);
        }
    };

    const init = () => {
        const containers = Array.from(document.querySelectorAll(CONTAINER_SELECTOR));
        containers.forEach(claimButtons);
        containers.filter(shouldRenderOnLoad).forEach((container) => render(container).catch(ignore));
        if (containers.length > 0) {
            INTERACTION_EVENTS.forEach((type) => document.addEventListener(type, onInteraction, true));
        }
    };

    window.mageosTurnstile = {
        /**
         * Put the widget's current token into the form's token field; the token is single-use,
         * so the field is removed and the widget reset right after the synchronous submit.
         */
        takeToken(form) {
            const container = findContainer(form);
            const widget = container && widgets.get(container);
            if (!widget || !widget.token) {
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
                reset(widget);
            }, 0);
            return true;
        },

        /**
         * Resolve once the form's widget has a token; null while an earlier request for the form is still open.
         */
        requestToken(form) {
            const container = findContainer(form);
            if (!container) {
                return Promise.reject('misconfigured');
            }
            claimButtons(container);
            const widget = getWidget(container);
            if (widget.pending) {
                return null;
            }
            widget.pending = render(container)
                .then(() => new Promise((resolve, reject) => {
                    if (widget.token) {
                        resolve();
                        return;
                    }
                    widget.waiters.push({resolve, reject});
                    if (widget.config.execution === 'execute' && !widget.executing) {
                        widget.executing = true;
                        window.turnstile.execute(widget.id);
                    }
                }))
                .catch((error) => {
                    throw error && error.message ? error.message : 'failed';
                })
                .finally(() => {
                    widget.pending = null;
                });
            return widget.pending;
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
