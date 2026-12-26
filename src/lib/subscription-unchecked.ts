export const SUBSCRIPTION_UNCHECKED_TITLE = "Can't Confirm Your Subscription";

export const SUBSCRIPTION_UNCHECKED_MESSAGE = "MeetCal couldn't check your subscription right now; please try again.";

export class SubscriptionUnchecked extends Error {
  constructor() {
    super(SUBSCRIPTION_UNCHECKED_MESSAGE);
    this.name = 'SubscriptionUnchecked';
  }
}
