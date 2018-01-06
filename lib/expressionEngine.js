var JSONPath = require('jsonpath-plus'),
    _ = require('lodash');

function testCondition(condition, value){
    var result = false;
    if (_.has(condition, '$eq')){
        result = _.eq(value,condition.$eq);
    }else if (_.has(condition, '$ne')){
        result = value !== condition.$ne;
    }else if (_.has(condition, '$gt')){
        result = _.gt(value,condition.$gt);
    }else if (_.has(condition, '$gte')){
        result = _.gte(value,condition.$gte);
    }else if (_.has(condition, '$lt')){
        result = _.lt(value,condition.$lt);
    }else if (_.has(condition, '$lte')){
        result = _.lte(value,condition.$lte);
    } else {
        throw 'Condition type: ' + condition + ' is unknown';
    }
    return result;
}

function _evaluate(document, expression, fieldValue){
    var result = false;
    if (expression.$and){
        _.forEach(expression.$and, function(condition) {
            result = _evaluate(document, condition, fieldValue);
            return result;
        })
    }else if (expression.$or) {
        _.forEach(expression.$or, function (condition) {
            result = _evaluate(document, condition, fieldValue);
            // We don't need to continue further if the result is truthy
            if (result) {
                // Stop the loop
                return false;
            }
        });
    }else if (fieldValue === undefined){
        _.forEach(expression, function(condition, fieldPath){
            var jpathResult;
            var value;
            try {
                jpathResult = JSONPath({json: document, path: fieldPath});
            }catch (e){
                // Stop the loop
                return false;
            }
            value = jpathResult && jpathResult.length === 1 ? jpathResult[0] : null;

            result = _evaluate(document, condition, value);

            if (!result){
                return false;
            }
        });

    }else{
        result = testCondition(expression, fieldValue);
    }
    return result;
}

function evaluate(document, expression){
    if (_.keys(expression).length > 1)
    {
        // Create an and
        expression = {
            $and : [expression]
        }
    }
    try{
        return _evaluate(document, expression);
    }catch (e){
        console.log('Error in expression engine: ', expression);
        return false;
    }

}

module.exports = {
    evaluate : evaluate
}