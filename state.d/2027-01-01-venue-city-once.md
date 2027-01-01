# Venue pages print the city once (2027-01-01)

- **Fixed:** the line under the venue name added "city, state" after the address even when the address already had the city. It now adds them only when the address does not contain the city after a comma, so "5406 South Tacoma Way" in Tacoma still shows its city.
- **Tested:** one new test in `tests/entity-seo.test.mjs`.
- **Exact next step:** after the merge deploys, open a venue page whose address includes the city and check that line.
