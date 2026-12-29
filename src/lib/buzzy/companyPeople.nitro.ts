/** Who is in a company, and joining or leaving one. The route itself is companyPeopleRoute in companyPeople.ts. */
import { personDoor } from "./door";
import { companyPeopleRoute } from "./companyPeople";

export default personDoor("/api/buzzy/company-people", companyPeopleRoute);
