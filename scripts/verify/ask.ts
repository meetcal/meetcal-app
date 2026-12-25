import { askToRead, questionsFor } from './questions';
import { linesChangedSinceMaster, linesThatRead } from './read-diff';

const questions = questionsFor(linesChangedSinceMaster(), linesThatRead);
console.log(questions.length > 0 ? askToRead(questions) : 'No line of this change needs a question answered.');
