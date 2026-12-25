import { memberIdNamesLifter } from '../convex/lib/memberIds';

describe('memberIdNamesLifter', () => {
  it.each([
    ['1035033', 'Megan Patton', 'megan smith'],
    ['1066372', 'Juan Felipe Osorio', 'juan felipe osorio ramirez'],
    ['1084623', 'Darius Castllo', 'darius castillo'],
    ['1086371', 'Maria Jose Romero', 'maria josé romero'],
    ['395', 'Gene  Barrett', 'gene barrett'],
    ['395', 'Maria Jose Romero', 'maria josé romero'],
    ['395', 'Ann Lee Smith', 'ann lee-smith'],
  ])('takes %s on %s as the membership number of %s', (memberId, name, lifter) => {
    expect(memberIdNamesLifter({ memberId, name }, [lifter])).toBe(true);
  });

  it.each([
    ['1166', 'Lori Fox', 'robin goad'],
    ['1980', 'William Adams', 'william brian'],
    ['1084355', 'Cory Aun', 'alberto gonzalez'],
    ['1084355', 'Cory J Aun', 'alberto j gonzalez'],
    ['1084355', 'Ana de la Cruz', 'juan de leon'],
    ['1084355', 'Bob Hall Jr', 'tim ray jr'],
  ])('does not take %s on %s as the membership number of %s', (memberId, name, lifter) => {
    expect(memberIdNamesLifter({ memberId, name }, [lifter])).toBe(false);
  });

  it('takes a number under any name the lifter was stored under, and none for a lifter with no names', () => {
    expect(memberIdNamesLifter({ memberId: '395', name: 'Avery Maiden' }, ['avery married', 'avery maiden'])).toBe(true);
    expect(memberIdNamesLifter({ memberId: '1084355', name: 'Avery Maiden' }, [])).toBe(false);
  });
});
