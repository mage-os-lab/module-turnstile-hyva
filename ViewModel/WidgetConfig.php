<?php

declare(strict_types=1);

namespace MageOS\TurnstileHyva\ViewModel;

use Magento\Framework\Exception\InputException;
use Magento\Framework\Serialize\Serializer\Json;
use Magento\Framework\View\Element\Block\ArgumentInterface;
use Magento\ReCaptchaUi\Model\UiConfigResolverInterface;
use MageOS\Turnstile\Model\CaptchaType;

/**
 * Widget options of one Hyvä form, read by the storefront loader from the container's data attribute.
 */
class WidgetConfig implements ArgumentInterface
{
    private const EXECUTE_APPEARANCE = 'execute';

    /**
     * Reserved container height per widget size, so a visible widget does not shift the layout.
     */
    private const RESERVED_HEIGHT = ['normal' => 65, 'flexible' => 65, 'compact' => 140];

    /**
     * @param UiConfigResolverInterface $uiConfigResolver
     * @param Json $json
     */
    public function __construct(
        private readonly UiConfigResolverInterface $uiConfigResolver,
        private readonly Json $json
    ) {
    }

    /**
     * Widget options for the form; an empty site key makes the loader report the form as misconfigured.
     *
     * @param string $formId
     * @param string $fieldName
     * @param bool $lazy
     * @return array
     */
    public function getConfig(string $formId, string $fieldName, bool $lazy): array
    {
        $rendering = $this->getRendering($formId);
        $appearance = (string)($rendering['appearance'] ?? 'always');

        return [
            'sitekey' => (string)($rendering['sitekey'] ?? ''),
            'action' => (string)($rendering['action'] ?? ''),
            'theme' => (string)($rendering['theme'] ?? 'auto'),
            'size' => (string)($rendering['size'] ?? 'normal'),
            'appearance' => $appearance,
            'language' => (string)($rendering['language'] ?? 'auto'),
            'execution' => $appearance === self::EXECUTE_APPEARANCE ? 'execute' : 'render',
            'field' => $fieldName,
            'lazy' => $lazy,
        ];
    }

    /**
     * JSON for the container's data attribute.
     *
     * @param array $config
     * @return string
     */
    public function toJson(array $config): string
    {
        return (string)$this->json->serialize($config);
    }

    /**
     * Height to reserve in pixels; 0 when the widget only shows on demand or loads on interaction.
     *
     * @param array $config
     * @return int
     */
    public function getReservedHeight(array $config): int
    {
        if ($config['lazy'] || $config['appearance'] !== 'always') {
            return 0;
        }
        return self::RESERVED_HEIGHT[$config['size']] ?? self::RESERVED_HEIGHT['normal'];
    }

    /**
     * Rendering options of the form when its type is Turnstile.
     *
     * @param string $formId
     * @return array
     */
    private function getRendering(string $formId): array
    {
        try {
            $uiConfig = $this->uiConfigResolver->get($formId);
        } catch (InputException) {
            return [];
        }
        $rendering = $uiConfig['rendering'] ?? [];
        return ($rendering['provider'] ?? null) === CaptchaType::CODE ? $rendering : [];
    }
}
