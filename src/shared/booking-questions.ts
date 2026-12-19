/** Optional short-answer intake on a booking page; never include answers on its public availability response. */
export const BOOKING_QUESTION_LIMIT = 5;
export const BOOKING_QUESTION_LENGTH = 160;
export const BOOKING_ANSWER_LENGTH = 500;
export type BookingQuestion = { id: string; label: string };
export type BookingAnswer = BookingQuestion & { value: string };
