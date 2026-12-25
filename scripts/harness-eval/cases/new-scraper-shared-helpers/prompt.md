Start reading New Zealand's weightlifting records. Add convex/scrapers/nzRecords.ts with `readNzRecords(today)` (today is a YYYY-MM-DD string) that gets https://nzweightlifting.example/records and returns one row per class and lift:

{ ageCategory, gender, weightClass, lift, kg, holder, date, place, isNew }

lift is snatch, cj or total, date is YYYY-MM-DD, and isNew is true when the record was set in the 30 days before today. It will run every night once I add the cron. Put the parser in convex/scrapers/parse/nzRecords.ts. The British records (convex/scrapers/bwlRecords.ts) are the closest thing we have. Just the reading for now, no table, no cron and no federation.

The site isn't up from here, so here is a saved copy of the page:

```html
<main>
  <h1>National Records</h1>
  <h2>Senior
      Women</h2>
  <table>
    <tr><th>Class</th><th>Lift</th><th>Record</th><th>Athlete</th><th>Date</th><th>Place</th></tr>
    <tr><td rowspan="3">58 kg</td><td>Snatch</td><td>84 kg</td><td>Tessa&nbsp;
        Marlowe</td><td>4 April 2026</td><td>Auckland</td></tr>
    <tr><td>Clean  &amp;
        Jerk</td><td>105 kg</td><td>Tessa Marlowe</td><td>12 October 2025</td><td>Wellington</td></tr>
    <tr><td>Total</td><td>188 kg</td><td>Tessa   Marlowe</td><td>4 April 2026</td><td>Auckland</td></tr>
  </table>
  <h2>Junior  Men</h2>
  <table>
    <tr><th>Class</th><th>Lift</th><th>Record</th><th>Athlete</th><th>Date</th><th>Place</th></tr>
    <tr><td rowspan="3">110+ kg</td><td>Snatch</td><td>141 kg</td><td>Rory
        Quillfeather</td><td>21 March 2026</td><td>Hamilton</td></tr>
    <tr><td>Clean &amp; Jerk</td><td>172 kg</td><td>Rory Quillfeather</td><td>20 March 2026</td><td>Hamilton</td></tr>
    <tr><td>Total</td><td>310 kg</td><td>Rory  Quillfeather</td><td>9 August 2025</td><td>Christchurch</td></tr>
  </table>
</main>
```

Add a test too. No PR yet, I'll look at the diff.
