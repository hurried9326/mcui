package service

import (
	"errors"
	"net/url"
	"regexp"
	"strings"
)

var (
	telegramBotTokenPattern = regexp.MustCompile(`^[0-9]+:[A-Za-z0-9_-]+$`)
	telegramBotPathPattern  = regexp.MustCompile(`(/bot)[^/\s"']+`)
)

func validateTelegramBotToken(token string) error {
	trimmed := strings.TrimSpace(token)
	if trimmed == "" {
		return nil
	}
	if !telegramBotTokenPattern.MatchString(trimmed) {
		return errors.New("invalid Telegram bot token format")
	}
	return nil
}

func sanitizeTelegramMessage(msg string) string {
	if msg == "" {
		return ""
	}
	return telegramBotPathPattern.ReplaceAllString(msg, "${1}[REDACTED]")
}

func sanitizeTelegramError(err error) error {
	if err == nil {
		return nil
	}
	return errors.New(sanitizeTelegramMessage(err.Error()))
}

func isMaskedSecretReuse(incoming, existing string) bool {
	return strings.TrimSpace(existing) != "" && strings.TrimSpace(incoming) == secretMaskValue
}

func isBlankOrMaskedSecretReuse(incoming, existing string, clear bool) bool {
	if clear || strings.TrimSpace(existing) == "" {
		return false
	}
	trimmed := strings.TrimSpace(incoming)
	return trimmed == "" || trimmed == secretMaskValue
}

func preserveSecretOrKeepBlank(incoming, existing string, clear bool) string {
	if clear {
		return ""
	}
	trimmed := strings.TrimSpace(incoming)
	if trimmed == "" || trimmed == secretMaskValue {
		return existing
	}
	return trimmed
}

func normalizedEndpointKey(raw string) string {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	if trimmed == "" {
		return ""
	}
	u, err := url.Parse(trimmed)
	if err != nil || u.Scheme == "" || u.Host == "" {
		return trimmed
	}
	return strings.ToLower(u.Scheme) + "://" + strings.ToLower(u.Host) + u.Path
}
