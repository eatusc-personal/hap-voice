import { describe, expect, it } from "vitest"
import { firstSentence, directReply, shapeReply, spokenDigits } from "../lib/shape"

const chat = (...t: string[]) => t.map((content, i) => ({ role: (t.length - i) % 2 ? "user" : "assistant", content }))
const ASK = "What is the best phone number to reach you?"

describe("phone numbers", () => {
  it("hears digits, words and doubles", () => {
    expect(spokenDigits("It's 2 1 3, 5 5 5, 0 1 4 7.").digits).toBe("2135550147")
    expect(spokenDigits("(213) 555-0147").digits).toBe("2135550147")
    expect(spokenDigits("two one three triple five oh one four seven").digits).toBe("2135550147")
  })
  it("reads back ten digits, with or without a leading 1", () => {
    expect(directReply(chat(ASK, "213-555-0147"))).toBe("I have 2 1 3, 5 5 5, 0 1 4 7. Is that right?")
    expect(directReply(chat(ASK, "+1 213 555 0147"))).toContain("2 1 3, 5 5 5, 0 1 4 7")
  })
  it("joins a number given in parts, either way round", () => {
    const rest = directReply(chat(ASK, "Two one three"))!
    expect(directReply(chat(ASK, "Two one three", rest, "555 0147"))).toContain("2 1 3, 5 5 5, 0 1 4 7")
    const area = directReply(chat(ASK, "555 0147"))!
    expect(area).toContain("area code")
    expect(directReply(chat(ASK, "555 0147", area, "it's 213"))).toContain("2 1 3, 5 5 5, 0 1 4 7")
  })
  it("joins an area code even when the model asked for it in its own words", () => {
    expect(directReply(chat("May I have your name?", "555 0147", "Could you give me the area code or the missing digits?", "213"))).toContain("2 1 3, 5 5 5, 0 1 4 7")
  })
  it("reads a corrected number back again", () => {
    const read = "I have 2 1 3, 5 5 5, 0 1 4 7. Is that right?"
    expect(directReply(chat(read, "No, the last four are 0 1 4 8"))).toContain("2 1 3, 5 5 5, 0 1 4 8")
    expect(directReply(chat(read, "No, the area code is 310"))).toContain("3 1 0, 5 5 5, 0 1 4 7")
    expect(directReply(chat(read, "Yes, and I sell 4500 units a month"))).toBeNull()
    expect(directReply(chat(read, "Yes"))).toBeNull()
  })
  it("leaves amounts and other numbers to the model", () => {
    expect(directReply(chat(ASK, "I have 500 products"))).toBeNull()
    expect(directReply(chat("Hello?", "Is it 399 for 5 products?"))).toBeNull()
    expect(directReply(chat("Hello?", "My order is 1234567890"))).toBeNull()
  })
})

describe("shapeReply", () => {
  it("drops a needless offer and keeps a needed one", () => {
    expect(shapeReply("The one-time fix costs $399 for five products. Would you like more details?", chat("Hello?", "How much is it?"))).toBe("The one-time fix costs $399 for five products.")
    const no = "I don't have that information. Would you like me to pass it to the team?"
    expect(shapeReply(no, chat("Hello?", "What is your tax ID?"))).toBe(no)
  })
  it("keeps the next step for an upset caller, and the question after a hello", () => {
    const sorry = "I'm sorry about that. I can take your name and number so the team can call you."
    expect(shapeReply(sorry, chat("Hello?", "Nobody answered my email!"))).toBe(sorry)
    expect(shapeReply("Yes, I can hear you. How can I help you?", chat("Hello?", "Can you hear me?"))).toContain("How can I help")
  })
  it("makes web addresses, numbers and lists speakable", () => {
    const h = chat("Hello?", "Where?")
    expect(shapeReply("Go to https://www.helpaproduct.com/amazon-listing-ads-fix.", h)).toBe("Go to helpaproduct.com slash amazon listing ads fix, with a dash between the words.")
    expect(shapeReply("It is at helpaproduct.com slash ai dash software.", h)).toBe("It is at helpaproduct.com slash ai dash software.")
    expect(shapeReply("Go to helpaproduct.com slash amazon dash listing dash ads dash fix.", h)).toBe("Go to helpaproduct.com slash amazon listing ads fix, with a dash between the words.")
    expect(shapeReply("Go to helpaproduct.com/weekly-ad-updates.", h)).toBe("Go to helpaproduct.com slash weekly ad updates, with a dash between the words.")
    expect(shapeReply("Call 213-410-2118. Email info@helpaproduct.com.", h)).toBe("Call 2 1 3, 4 1 0, 2 1 1 8. Email info@helpaproduct.com.")
  })
  it("hangs up only after a goodbye", () => {
    expect(shapeReply("We are in California. [END]", chat("Hello?", "Where are you?"))).toBe("We are in California.")
    expect(shapeReply("Goodbye. [END]", chat("Hello?", "That's all, bye."))).toBe("Goodbye. [END]")
    expect(shapeReply("Of course. What's your name? [END]", chat("Hello?", "No thanks, I'd rather leave a message."))).not.toContain("[END]")
    expect(shapeReply("I'll pass that along. Have a great day!", chat("Hello?", "That's all correct. I have one more question."))).not.toContain("[END]")
  })
})

// Found by a Codex review on 2026-12-31, each with the words that caused it.
describe("reviewed cases", () => {
  const READ = "I have 2 1 3, 5 5 5, 0 1 4 7. Is that right?"
  const h = (said: string) => chat("Hello?", said)
  it("does not hang up on a customer", () => {
    for (const said of ["Do I press one to talk to a person?", "This is an urgent message for Eric about my account.", "I had to press two to get here"])
      expect(directReply(h(said))).toBeNull()
    expect(shapeReply("No thanks, we are all set. Goodbye.", h("I am calling on behalf of my boss to get a quote."))).not.toContain("[END]")
  })
  it("hangs up after a farewell", () => {
    expect(shapeReply("You too, have a great day! [END]", h("Thanks, take care."))).toContain("[END]")
  })
  it("reads back the number the caller meant", () => {
    expect(directReply(chat(ASK, "213-555-0147 or 310-555-0148"))).toBeNull()
    expect(directReply(chat(READ, "That is right, extension 1234"))).toBeNull()
  })
  it("hands anything unclear to the model", () => {
    for (const said of ["213-555-0147, sorry, 310-555-0148", "555-0147, area code 310.", "My number is 213-555-0147, sorry, 0148.", "213 555 0147 extension 12"])
      expect(directReply(chat(ASK, said))).toBeNull()
    for (const said of ["No, use 310-555-0148, not 213-555-0147.", "No, the last two are 48, not 47.", "No, the area code is 310 and the last four are 0148.", "No, the first three after the area code are 556.", "No, the last four are 0148, extension 1234.", "No, the last three, 148"])
      expect(directReply(chat(READ, said))).toBeNull()
    for (const said of ["Don't call 213-555-0147. That's my old number.", "It's 213-555-0147 but only after five", "213-555-0147, ask for Dana"])
      expect(directReply(chat(ASK, said))).toBeNull()
    expect(directReply(chat(ASK, "213-555-0", "That number sounds short. What's the area code?", "Ending in 248."))).toBeNull()
    expect(directReply(chat(ASK, "213 555 0", "That number sounds short. What's the area code?", "The last three are 247."))).toBeNull()
  })
  it("does not take a sales call or callback instructions for a goodbye", () => {
    expect(shapeReply("Yes, we can take care of your Amazon ads.", h("Can you take care of our Amazon ads?"))).not.toContain("[END]")
    expect(directReply(h("Press two for sales when you call back."))).toBeNull()
    expect(directReply(h("When you call back, press two for sales."))).toBeNull()
  })
  it("says every page so that it can be typed", () => {
    const both = "Go to helpaproduct.com slash amazon dash listing dash ads dash fix or slash walmart dash listing dash ads dash fix."
    expect(shapeReply(both, h("How do I order?"))).toBe("Go to helpaproduct.com slash amazon listing ads fix or slash walmart listing ads fix, with a dash between the words.")
    expect(shapeReply("It's at helpaproduct.com/work/sme-finance-command-center.", h("Where?"))).toBe("It's at helpaproduct.com slash work slash sme finance command center, with a dash between the words.")
    const said = "Go to helpaproduct.com slash weekly ad updates, with a dash between the words."
    expect(shapeReply(said, h("Where?"))).toBe(said)
    const ask = "We run online stores and build custom software. Would you like to know about stores or software?"
    expect(shapeReply(ask, h("What do you do?"))).toBe(ask)
  })
  it("does not put the end of a number in front", () => {
    expect(directReply(chat(ASK, "Area code 213, 555-0."))).toContain("all ten digits")
    expect(directReply(chat(ASK, "213-555-0"))).toContain("all ten digits")
  })
  it("keeps what it promises to pass on, and hears out odd callers", () => {
    const said = "Thanks, Dana. We reply within one business day. I can pass along that you'd prefer a call after three."
    expect(shapeReply(said, h("After three would be best."))).toBe(said)
    expect(directReply(h("We need a phone system that says press one for sales, press two for support."))).toBeNull()
  })
  it("never deletes what the caller needs", () => {
    const keep: [string, string][] = [
      ["Could you have Eric give me a call?", "Sure, I'll let Eric know you'd like a call. May I take your name?"],
      ["Please leave a message for Eric. I need the revised quote.", "Of course. I can pass your request for the revised quote to Eric. Would you like me to include your phone number?"],
      ["How do I get the free audit?", "The audit is free for Amazon and Walmart sellers. If you like, I can give you the link: helpaproduct.com slash free dash audit."],
      ["What do I get for $399 and when do I pay?", "The $399 one-time fix covers up to five products on Amazon or Walmart. You get a listing file with new titles and bullets, an ads file with new campaigns, three new pictures, and a short report explaining what we changed. You upload the files to your own seller account. You pay after we deliver all the finished files to you by email."],
      ["Before I hang up, I have two questions. First, what's your email?", "You can email us at info@helpaproduct.com. Have a great day!"],
    ]
    for (const [said, reply] of keep) expect(shapeReply(reply, h(said))).toBe(reply)
    expect(directReply(chat(ASK, "Two one three, five five five, oh."))).toContain("all ten digits")
    expect(directReply(chat(ASK, "Two one three five five five zero."))).toContain("all ten digits")
  })
  it("asks once, and stops after a complete answer", () => {
    expect(shapeReply("Refund terms are not published. I can pass your question to the team if you like. Would you like me to do that?", h("Can I get a refund?"))).toBe("Refund terms are not published. I can pass your question to the team if you like.")
    const twice = "Nobody can pick up right now. I can ask Eric to call you back. Would you like me to do that?"
    expect(shapeReply(twice, h("Is Eric there?"))).toBe(twice)
    const full = "The one-time fix for both Amazon and Walmart together costs $599 for up to 5 products."
    expect(shapeReply(full + " Would you like to know what is included in the fix?", h("What does it cost for both?"))).toBe(full)
    expect(shapeReply(full + " Would you like me to take a message for the team?", h("What does it cost for both?"))).toBe(full)
    const no = "There is no published price for more than 5 products at this time, I'm afraid. Would you like me to take a message?"
    expect(shapeReply(no, h("What about 12 products?"))).toBe(no)
    expect(directReply(chat(ASK, "Five five three, three three two two."))).toContain("What's the area code?")
  })
  it("reads a number back when the model forgets, and only then", () => {
    const said = "I'd like a call back about my Walmart ads. It's Dana Reed, my number is 213-555-0147."
    expect(shapeReply("Thanks, Dana. I will pass that on.", h(said))).toBe("I have 2 1 3, 5 5 5, 0 1 4 7. Is that right?")
    expect(shapeReply("Thanks, Dana. I have 213-555-0147. Is that right?", h(said))).toBe("Thanks, Dana. I have 2 1 3, 5 5 5, 0 1 4 7. Is that right?")
    for (const no of ["Don't call my old number, 213-555-0147.", "My order number is 2345678901."])
      expect(shapeReply("Understood, thank you.", h(no))).toBe("Understood, thank you.")
  })
  it("trusts the model when it dealt with the number", () => {
    const keep: [string, string][] = [
      ["Can you call me back at 213-555-0147? How much is the fix?", "The fix costs $399 for up to five products."],
      ["Is the number on your website 213-410-2118?", "Yes, that's our phone number."],
      ["Is Eric there?", "Eric is away from the phone right now, but I can pass along a message. May I take a message with your name and number?"],
    ]
    for (const [said, reply] of keep) expect(shapeReply(reply, h(said))).toBe(reply)
    expect(shapeReply("I have 310-555-0147. Is that right?", h("My number is 555-0147, area code 310."))).toBe("I have 3 1 0, 5 5 5, 0 1 4 7. Is that right?")
    expect(shapeReply("Go to helpaproduct.com slash A.I. software.", h("Where?"))).toBe("Go to helpaproduct.com slash ai dash software.")
  })
  it("leaves emails alone and spells the AI page", () => {
    const mail = "I have dana__lee@yahoo.com. Is that right?"
    expect(shapeReply(mail, h("dana lee"))).toBe(mail)
    expect(shapeReply("Go to helpaproduct.com slash A I software.", h("Where?"))).toBe("Go to helpaproduct.com slash ai dash software.")
  })
  it("handles the last reviewed cases", () => {
    const again = directReply(chat(ASK, "213-555-0"))!
    expect(directReply(chat(ASK, "213-555-0", again, "248."))).toBe(again)
    const how = "We offer a free audit for Amazon and Walmart ads. If you want to apply, just go to helpaproduct.com slash free audit."
    expect(shapeReply(how, h("How do I apply for the free audit?"))).toContain("slash free dash audit")
    const hyphens = "Go to helpaproduct.com slash amazon listing ads fix, with hyphens between the words."
    expect(shapeReply(hyphens, h("Where?"))).toBe(hyphens)
  })
  it("does not mix in other numbers", () => {
    expect(directReply(chat("Hello?", "We sell 310 products.", "What is your phone number?", "555-0147"))).toContain("area code")
    expect(directReply(h("My order number is 2345678901."))).toBeNull()
  })
  it("keeps sentences that matter", () => {
    const audit = "Yes, we can help with your Amazon or Walmart ads. If you have an ads account, the audit is free."
    expect(shapeReply(audit, h("Can you help with my ads?"))).toBe(audit)
    const which = "We run online stores and build custom AI tools. Would you like help with a store or with software?"
    expect(shapeReply(which, h("What do you do?"))).toBe(which)
    const long = "The $399 fix includes new titles and bullets for your listings, an ads file with new campaigns, three new pictures, and a short report explaining what we changed. You upload the files yourself and pay only after we deliver them. We cannot guarantee that your sales will go up after you upload the files."
    expect(shapeReply(long, h("What do I get for $399 and do you guarantee sales?"))).toContain("cannot guarantee")
  })
})

describe("firstSentence", () => {
  const h = [{ role: "user", content: "How much?" }]
  it("waits until the sentence is over and long enough", () => {
    expect(firstSentence("It's $399, once, for 5 products.", h)).toBeNull()
    expect(firstSentence("It's $399, once, for 5 products. You", h)).toBe("It's $399, once, for 5 products.")
    expect(firstSentence("No. It's three in total. We", h)).toBe("No. It's three in total.")
    expect(firstSentence("Version 2.5 costs the same as before", h)).toBeNull()
  })
  it("leaves page addresses, the hang-up mark and phone numbers to shapeReply", () => {
    expect(firstSentence("It's at helpaproduct.com slash free dash audit. You can", h)).toBeNull()
    expect(firstSentence("Thanks for calling us today. [END]", h)).toBeNull()
    expect(firstSentence("Thanks, I have noted that down. What", [{ role: "user", content: "My number is 213 555 0148" }])).toBeNull()
  })
})
