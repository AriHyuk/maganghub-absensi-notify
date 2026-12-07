/** Only the configured owner may use the bot in a private chat. */
export function isAuthorizedTelegramMessage(message, allowedChatId) {
  if (!allowedChatId || message?.chat?.type !== 'private') return false;
  return String(message.chat.id) === String(allowedChatId)
    && String(message.from?.id) === String(allowedChatId);
}
