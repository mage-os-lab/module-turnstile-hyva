<?php

declare(strict_types=1);

namespace MageOS\TurnstileHyva\ViewModel;

use Magento\Framework\App\Config\ScopeConfigInterface;
use Magento\Framework\View\Element\Block\ArgumentInterface;
use Magento\Store\Model\ScopeInterface;
use MageOS\Turnstile\Model\CaptchaType;

class ScriptLoader implements ArgumentInterface
{
    /**
     * @param ScopeConfigInterface $scopeConfig
     */
    public function __construct(private readonly ScopeConfigInterface $scopeConfig)
    {
    }

    /**
     * Whether any storefront form uses Turnstile at the frontend resolver's website scope.
     *
     * @return bool
     */
    public function shouldLoad(): bool
    {
        $types = $this->scopeConfig->getValue('recaptcha_frontend/type_for', ScopeInterface::SCOPE_WEBSITE);

        return is_array($types) && in_array(CaptchaType::CODE, $types, true);
    }
}
